import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  FileTouch,
  Run,
  RunSummary,
  SandboxMode,
  TokenUsage,
  TraceEvent,
  Turn,
} from '../../shared/types.js';
import { detectGitBranch } from '../git-diff.js';
import { parseProgressFromText } from '../progress-parser.js';
import { truncateDetail } from './codex-parser.js';

export interface CodexSessionScannerOptions {
  sessionsDir?: string;
  maxSessions?: number;
  activeWindowMs?: number;
}

interface CachedSummary {
  mtimeMs: number;
  size: number;
  summary: RunSummary | null;
}

interface IncrementalState {
  filePath: string;
  byteOffset: number;
  partialLine: string;
  mtimeMs: number;
  cachedSize: number;
  cachedRun: Run | null;
  sessionId: string;
  cwd: string;
  gitBranch?: string;
  model?: string;
  sandbox: SandboxMode;
  createdAt: string;
  updatedAt: string;
  seq: number;
  turns: Turn[];
  currentTurn: Turn | null;
}

const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 32 * 1024;
const STREAM_CHUNK_BYTES = 256 * 1024;

function defaultSessionsDir(): string {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'sessions');
}

function unwrapCommand(cmd: unknown): string {
  if (typeof cmd === 'string') return cmd;
  if (Array.isArray(cmd)) {
    const parts = cmd.map((c) => String(c));
    if (
      parts.length === 3 &&
      /^(\/bin\/|\/usr\/bin\/)?(sh|bash|zsh)$/.test(parts[0]!) &&
      (parts[1] === '-c' || parts[1] === '-lc')
    ) {
      return parts[2]!;
    }
    return parts.join(' ');
  }
  return '';
}

function countDiffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

function normalizeAction(raw: unknown): FileTouch['action'] {
  if (typeof raw !== 'string') return 'unknown';
  const lower = raw.toLowerCase();
  if (lower === 'add' || lower === 'create' || lower === 'created' || lower === 'new') return 'created';
  if (lower === 'update' || lower === 'modify' || lower === 'modified' || lower === 'edit') return 'modified';
  if (lower === 'delete' || lower === 'deleted' || lower === 'remove' || lower === 'removed') return 'deleted';
  return 'unknown';
}

function firstLine(text: string, maxLen = 120): string {
  const clean = text.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const rec = block as Record<string, unknown>;
    if (typeof rec.text === 'string' && rec.text.trim()) {
      parts.push(rec.text);
    }
  }
  return parts.join('\n').trim();
}

function normalizeSandbox(raw: unknown): SandboxMode {
  if (raw === 'read-only' || raw === 'workspace-write' || raw === 'danger-full-access') {
    return raw;
  }
  if (raw && typeof raw === 'object') {
    const mode = (raw as Record<string, unknown>).mode ?? (raw as Record<string, unknown>).type;
    if (mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access') {
      return mode;
    }
  }
  return 'workspace-write';
}

function mergeFileTouch(target: FileTouch[], incoming: FileTouch): void {
  const existing = target.find((f) => f.path === incoming.path);
  if (existing) {
    if (incoming.action !== 'unknown') existing.action = incoming.action;
    if (incoming.additions !== undefined) existing.additions = (existing.additions ?? 0) + incoming.additions;
    if (incoming.deletions !== undefined) existing.deletions = (existing.deletions ?? 0) + incoming.deletions;
  } else {
    target.push(incoming);
  }
}

function fallbackSessionIdFromFilename(filePath: string): string {
  const match = path.basename(filePath).match(/([0-9a-f-]{8,})\.jsonl$/i);
  return match?.[1] ?? path.basename(filePath, '.jsonl');
}

function readHeadAndTailLines(filePath: string, size: number): { headLines: string[]; tailLines: string[] } {
  const fd = fs.openSync(filePath, 'r');
  try {
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      const buf = Buffer.alloc(size);
      const bytesRead = fs.readSync(fd, buf, 0, size, 0);
      const lines = buf.subarray(0, bytesRead).toString('utf8').split(/\r?\n/);
      return { headLines: lines, tailLines: lines };
    }

    const headBuf = Buffer.alloc(HEAD_BYTES);
    const headRead = fs.readSync(fd, headBuf, 0, HEAD_BYTES, 0);
    const headRaw = headBuf.subarray(0, headRead).toString('utf8');
    const headLines = headRaw.split(/\r?\n/);
    // Drop possibly truncated last line of head window
    headLines.pop();

    const tailBuf = Buffer.alloc(TAIL_BYTES);
    const tailOffset = Math.max(0, size - TAIL_BYTES);
    const tailRead = fs.readSync(fd, tailBuf, 0, TAIL_BYTES, tailOffset);
    const tailRaw = tailBuf.subarray(0, tailRead).toString('utf8');
    const tailLines = tailRaw.split(/\r?\n/);
    // Drop possibly truncated first line of tail window
    if (tailOffset > 0) tailLines.shift();

    return { headLines, tailLines };
  } finally {
    fs.closeSync(fd);
  }
}

function extractSessionMetaFast(line: string): { sessionId?: string; cwd?: string; timestamp?: string } {
  const sid =
    line.match(/"session_id"\s*:\s*"([^"]+)"/)?.[1] ??
    line.match(/"payload"\s*:\s*\{[^{]*"id"\s*:\s*"([^"]+)"/)?.[1];
  const cwd = line.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)+)"/)?.[1];
  const ts = line.match(/"timestamp"\s*:\s*"([^"]+)"/)?.[1];
  let unescapedCwd = cwd;
  if (cwd && cwd.includes('\\')) {
    try {
      unescapedCwd = JSON.parse(`"${cwd}"`) as string;
    } catch {
      unescapedCwd = cwd;
    }
  }
  return { sessionId: sid, cwd: unescapedCwd, timestamp: ts };
}

function parseSummaryFast(
  filePath: string,
  stat: fs.Stats,
  activeWindowMs: number,
): RunSummary | null {
  let headLines: string[];
  let tailLines: string[];
  try {
    ({ headLines, tailLines } = readHeadAndTailLines(filePath, stat.size));
  } catch {
    return null;
  }

  let sessionId = '';
  let cwd = process.cwd();
  let model: string | undefined;
  let sandbox: SandboxMode = 'workspace-write';
  let createdAt = new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
  let updatedAt = new Date(stat.mtimeMs).toISOString();
  let firstPrompt = '';
  let hasTurnEvent = false;
  let turnCount = 0;

  for (const line of headLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Fast regex path for huge session_meta blobs (often 40-100KB of system instructions)
    if (trimmed.includes('"session_meta"') && trimmed.length > 4096) {
      const meta = extractSessionMetaFast(trimmed);
      if (meta.sessionId) sessionId = meta.sessionId;
      if (meta.cwd) cwd = meta.cwd;
      if (meta.timestamp) createdAt = meta.timestamp;
      continue;
    }
    // Fast pre-filter skips JSON.parse on irrelevant command/reasoning payload lines.
    if (
      !trimmed.includes('"session_meta"') &&
      !trimmed.includes('"turn_context"') &&
      !trimmed.includes('"thread_settings_applied"') &&
      !trimmed.includes('"task_started"') &&
      !trimmed.includes('"UserMessage"')
    ) {
      continue;
    }
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const topType = typeof obj.type === 'string' ? obj.type : '';
    const payload =
      obj.payload && typeof obj.payload === 'object'
        ? (obj.payload as Record<string, unknown>)
        : undefined;

    if (topType === 'session_meta' && payload) {
      if (typeof payload.session_id === 'string') sessionId = payload.session_id;
      else if (typeof payload.id === 'string') sessionId = payload.id;
      if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd;
      if (typeof payload.timestamp === 'string') createdAt = payload.timestamp;
      continue;
    }

    if (topType === 'turn_context' && payload) {
      if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd;
      if (payload.sandbox_policy) sandbox = normalizeSandbox(payload.sandbox_policy);
      continue;
    }

    if (topType === 'event_msg' && payload) {
      const evType = typeof payload.type === 'string' ? payload.type : '';
      if (evType === 'thread_settings_applied') {
        const settings =
          payload.thread_settings && typeof payload.thread_settings === 'object'
            ? (payload.thread_settings as Record<string, unknown>)
            : undefined;
        if (settings && typeof settings.model === 'string') model = settings.model;
      } else if (evType === 'task_started') {
        hasTurnEvent = true;
        turnCount += 1;
      } else if (evType === 'item_completed' && payload.item && typeof payload.item === 'object') {
        const item = payload.item as Record<string, unknown>;
        if (item.type === 'UserMessage' && !firstPrompt) {
          firstPrompt = extractTextFromContent(item.content);
          hasTurnEvent = true;
        }
      }
    }
  }

  let lastLifecycle: 'started' | 'complete' | 'aborted' | null = null;
  let lastStartedAt: string | undefined;

  for (const line of tailLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isLifecycleLine =
      trimmed.includes('"task_started"') ||
      trimmed.includes('"task_complete"') ||
      trimmed.includes('"turn_aborted"');
    if (!isLifecycleLine) {
      // Cheap timestamp extraction without full JSON.parse when not a lifecycle line.
      const tsMatch = trimmed.match(/"timestamp"\s*:\s*"([^"]+)"/);
      if (tsMatch?.[1]) updatedAt = tsMatch[1];
      continue;
    }
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    const ts = typeof obj.timestamp === 'string' ? obj.timestamp : updatedAt;
    updatedAt = ts;
    if (obj.type === 'event_msg' && obj.payload && typeof obj.payload === 'object') {
      const evType = (obj.payload as Record<string, unknown>).type;
      if (evType === 'task_started') {
        hasTurnEvent = true;
        lastLifecycle = 'started';
        lastStartedAt = ts;
      } else if (evType === 'task_complete') {
        hasTurnEvent = true;
        lastLifecycle = 'complete';
      } else if (evType === 'turn_aborted') {
        hasTurnEvent = true;
        lastLifecycle = 'aborted';
      }
    }
  }

  if (!hasTurnEvent) return null;
  if (!sessionId) sessionId = fallbackSessionIdFromFilename(filePath);

  const recentlyModified = Date.now() - stat.mtimeMs <= activeWindowMs;
  let status: RunSummary['status'];
  if (lastLifecycle === 'complete') {
    status = 'idle';
  } else if (lastLifecycle === 'aborted') {
    status = 'stopped';
  } else {
    status = recentlyModified ? 'running' : 'stopped';
  }

  return {
    id: `ext-${sessionId}`,
    source: 'external',
    gitBranch: detectGitBranch(cwd),
    executor: 'codex',
    title: firstPrompt ? firstLine(firstPrompt, 58) : `Codex ${sessionId.slice(0, 8)}`,
    cwd,
    sandbox,
    model,
    sessionId,
    status,
    createdAt,
    updatedAt,
    turnCount: Math.max(1, turnCount),
    filesTouchedCount: 0,
    lastSeq: 0,
    activeTurnStatus: status === 'running' ? 'running' : status === 'idle' ? 'completed' : 'interrupted',
    activeTurnStartedAt: lastStartedAt,
  };
}

function createInitialState(filePath: string, stat: fs.Stats): IncrementalState {
  const createdAt = new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
  const updatedAt = new Date(stat.mtimeMs).toISOString();
  return {
    filePath,
    byteOffset: 0,
    partialLine: '',
    mtimeMs: stat.mtimeMs,
    cachedSize: -1,
    cachedRun: null,
    sessionId: '',
    cwd: process.cwd(),
    sandbox: 'workspace-write',
    createdAt,
    updatedAt,
    seq: 0,
    turns: [],
    currentTurn: null,
  };
}

function applyRolloutLine(state: IncrementalState, line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  // Skip irrelevant high-volume rollout line types (response_item, world_state, token_usage_record)
  // before invoking JSON.parse — cuts full-session parse CPU by ~45-70%.
  if (
    !trimmed.includes('"event_msg"') &&
    !trimmed.includes('"session_meta"') &&
    !trimmed.includes('"turn_context"')
  ) {
    return;
  }
  if (trimmed.includes('"session_meta"') && trimmed.length > 4096) {
    const meta = extractSessionMetaFast(trimmed);
    if (meta.sessionId) state.sessionId = meta.sessionId;
    if (meta.cwd) {
      state.cwd = meta.cwd;
      state.gitBranch = detectGitBranch(state.cwd);
    }
    if (meta.timestamp) state.createdAt = meta.timestamp;
    return;
  }
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }

  const ts = typeof obj.timestamp === 'string' ? obj.timestamp : state.updatedAt;
  const topType = typeof obj.type === 'string' ? obj.type : '';
  const payload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : undefined;

  const ensureTurn = (initialPrompt = '(Background Codex turn)'): Turn => {
    if (state.currentTurn) return state.currentTurn;
    const index = state.turns.length + 1;
    const turn: Turn = {
      id: `turn-${index}`,
      index,
      sender: 'external',
      prompt: initialPrompt,
      status: 'running',
      createdAt: ts,
      startedAt: ts,
      filesTouched: [],
      events: [],
      seenByCat: true,
    };
    state.turns.push(turn);
    state.currentTurn = turn;
    return turn;
  };

  const pushEvent = (turn: Turn, evt: Omit<TraceEvent, 'seq' | 'turnId' | 'ts'>) => {
    state.seq += 1;
    turn.events.push({
      seq: state.seq,
      turnId: turn.id,
      ts,
      ...evt,
    });
    state.updatedAt = ts;
  };

  if (topType === 'session_meta' && payload) {
    if (typeof payload.session_id === 'string') state.sessionId = payload.session_id;
    else if (typeof payload.id === 'string') state.sessionId = payload.id;
    if (typeof payload.cwd === 'string' && payload.cwd) {
      state.cwd = payload.cwd;
      state.gitBranch = detectGitBranch(state.cwd);
    }
    if (typeof payload.timestamp === 'string') state.createdAt = payload.timestamp;
    return;
  }

  if (topType === 'turn_context' && payload) {
    if (typeof payload.cwd === 'string' && payload.cwd && payload.cwd !== state.cwd) {
      state.cwd = payload.cwd;
      state.gitBranch = detectGitBranch(state.cwd);
    }
    if (payload.sandbox_policy) state.sandbox = normalizeSandbox(payload.sandbox_policy);
    return;
  }

  if (topType !== 'event_msg' || !payload) return;
  const evType = typeof payload.type === 'string' ? payload.type : '';

  if (evType === 'thread_settings_applied') {
    const settings =
      payload.thread_settings && typeof payload.thread_settings === 'object'
        ? (payload.thread_settings as Record<string, unknown>)
        : undefined;
    if (settings && typeof settings.model === 'string') state.model = settings.model;
    return;
  }

  if (evType === 'task_started') {
    state.currentTurn = null;
    const turn = ensureTurn('(Waiting for prompt…)');
    pushEvent(turn, {
      kind: 'status',
      status: 'in_progress',
      summary: 'Background Codex turn started',
    });
    return;
  }

  if (evType === 'item_completed' && payload.item && typeof payload.item === 'object') {
    const item = payload.item as Record<string, unknown>;
    const itemType = typeof item.type === 'string' ? item.type : '';
    const itemId = typeof item.id === 'string' ? item.id : undefined;

    if (itemType === 'UserMessage') {
      const text = extractTextFromContent(item.content);
      const turn = ensureTurn(text || '(Background prompt)');
      if (text) turn.prompt = text;
      return;
    }

    if (itemType === 'Reasoning') {
      const summaryArr = Array.isArray(item.summary_text)
        ? item.summary_text.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      const rawArr = Array.isArray(item.raw_content)
        ? item.raw_content.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      const body = [...summaryArr, ...rawArr].join('\n').trim();
      if (body) {
        const turn = ensureTurn();
        pushEvent(turn, {
          kind: 'reasoning',
          itemId,
          status: 'completed',
          summary: firstLine(body),
          detail: truncateDetail(body),
        });
      }
      return;
    }

    if (itemType === 'CommandExecution') {
      const turn = ensureTurn();
      const command = unwrapCommand(item.command);
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
      const output =
        typeof item.aggregated_output === 'string'
          ? item.aggregated_output
          : typeof item.output === 'string'
            ? item.output
            : typeof item.stdout === 'string'
              ? item.stdout
              : undefined;
      const failed = typeof exitCode === 'number' && exitCode !== 0;
      const truncatedOut = truncateDetail(output);
      const prog = parseProgressFromText(truncatedOut);
      if (prog) {
        turn.liveProgress = prog;
      }
      pushEvent(turn, {
        kind: 'command',
        itemId,
        status: failed ? 'failed' : 'completed',
        command,
        exitCode,
        summary: `${firstLine(command || 'command', 110)}${exitCode !== undefined ? ` (exit ${exitCode})` : ''}`,
        detail: truncatedOut,
      });
      return;
    }

    if (itemType === 'FileChange') {
      const turn = ensureTurn();
      const files: FileTouch[] = [];
      const diffs: string[] = [];

      const rawChanges = item.changes;
      if (rawChanges && typeof rawChanges === 'object' && !Array.isArray(rawChanges)) {
        for (const [rawPath, changeVal] of Object.entries(rawChanges as Record<string, unknown>)) {
          const rec =
            changeVal && typeof changeVal === 'object'
              ? (changeVal as Record<string, unknown>)
              : {};
          const absPath = path.isAbsolute(rawPath)
            ? path.normalize(rawPath)
            : path.resolve(state.cwd, rawPath);
          const rel = path.relative(state.cwd, absPath);
          const displayPath = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : absPath;
          const unified = typeof rec.unified_diff === 'string' ? rec.unified_diff : undefined;
          const stats = unified ? countDiffStats(unified) : undefined;
          const touch: FileTouch = {
            path: absPath,
            displayPath,
            action: normalizeAction(rec.type ?? rec.kind ?? rec.action),
            additions: stats?.additions,
            deletions: stats?.deletions,
          };
          files.push(touch);
          mergeFileTouch(turn.filesTouched, touch);
          if (unified) {
            diffs.push(`--- ${displayPath}\n${unified}`);
          }
        }
      }

      const names = files.map((f) => f.displayPath);
      const summary =
        names.length === 0
          ? 'File changes'
          : names.length <= 3
            ? `Changed ${names.join(', ')}`
            : `Changed ${names.slice(0, 3).join(', ')} (+${names.length - 3} more)`;
      pushEvent(turn, {
        kind: 'file_change',
        itemId,
        status: 'completed',
        summary,
        files,
        detail: diffs.length > 0 ? truncateDetail(diffs.join('\n')) : undefined,
      });
      return;
    }

    if (itemType === 'AgentMessage') {
      const text = extractTextFromContent(item.content);
      if (text) {
        const turn = ensureTurn();
        turn.finalReply = text;
        pushEvent(turn, {
          kind: 'agent_message',
          itemId,
          status: 'completed',
          summary: firstLine(text),
          detail: truncateDetail(text),
        });
      }
      return;
    }
  }

  if (evType === 'token_count') {
    const info =
      payload.info && typeof payload.info === 'object'
        ? (payload.info as Record<string, unknown>)
        : undefined;
    const usageObj =
      (info?.last_token_usage && typeof info.last_token_usage === 'object'
        ? (info.last_token_usage as Record<string, unknown>)
        : undefined) ??
      (info?.total_token_usage && typeof info.total_token_usage === 'object'
        ? (info.total_token_usage as Record<string, unknown>)
        : undefined);
    const targetTurn: Turn | undefined = state.currentTurn ?? state.turns[state.turns.length - 1];
    if (usageObj && targetTurn) {
      const usage: TokenUsage = {
        inputTokens: typeof usageObj.input_tokens === 'number' ? usageObj.input_tokens : undefined,
        outputTokens: typeof usageObj.output_tokens === 'number' ? usageObj.output_tokens : undefined,
        cachedInputTokens:
          typeof usageObj.cached_input_tokens === 'number' ? usageObj.cached_input_tokens : undefined,
        reasoningOutputTokens:
          typeof usageObj.reasoning_output_tokens === 'number'
            ? usageObj.reasoning_output_tokens
            : undefined,
      };
      targetTurn.tokenUsage = usage;
    }
    return;
  }

  if (evType === 'task_complete') {
    const turn = ensureTurn();
    if (typeof payload.last_agent_message === 'string' && payload.last_agent_message.trim()) {
      turn.finalReply = payload.last_agent_message;
    }
    turn.status = 'completed';
    turn.endedAt = ts;
    const total = (turn.tokenUsage?.inputTokens ?? 0) + (turn.tokenUsage?.outputTokens ?? 0);
    pushEvent(turn, {
      kind: 'usage',
      status: 'completed',
      summary: total > 0 ? `Turn completed (${total.toLocaleString('en-US')} tokens)` : 'Turn completed',
    });
    state.currentTurn = null;
    return;
  }

  if (evType === 'turn_aborted') {
    const turn = ensureTurn();
    turn.status = 'interrupted';
    turn.endedAt = ts;
    const reason = typeof payload.reason === 'string' ? payload.reason : 'interrupted';
    pushEvent(turn, {
      kind: 'status',
      status: 'failed',
      summary: `Turn aborted (${reason})`,
    });
    state.currentTurn = null;
  }
}

function advanceIncrementalState(state: IncrementalState, stat: fs.Stats): void {
  if (stat.size <= state.byteOffset) {
    state.mtimeMs = stat.mtimeMs;
    return;
  }

  const fd = fs.openSync(state.filePath, 'r');
  try {
    const chunkBuf = Buffer.alloc(Math.min(STREAM_CHUNK_BYTES, stat.size - state.byteOffset));
    let pos = state.byteOffset;
    while (pos < stat.size) {
      const toRead = Math.min(chunkBuf.length, stat.size - pos);
      const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;

      const text = state.partialLine + chunkBuf.subarray(0, bytesRead).toString('utf8');
      const lines = text.split(/\r?\n/);
      state.partialLine = lines.pop() ?? '';
      for (const line of lines) {
        applyRolloutLine(state, line);
      }
    }
    state.byteOffset = pos;
    state.mtimeMs = stat.mtimeMs;
  } finally {
    fs.closeSync(fd);
  }
}

function materializeRun(state: IncrementalState, activeWindowMs: number): Run | null {
  if (state.turns.length === 0) return null;
  const sessionId = state.sessionId || fallbackSessionIdFromFilename(state.filePath);
  const lastTurn = state.turns[state.turns.length - 1]!;
  const recentlyModified = Date.now() - state.mtimeMs <= activeWindowMs;

  let runStatus: Run['status'];
  if (lastTurn.status === 'running') {
    if (recentlyModified) {
      runStatus = 'running';
    } else {
      lastTurn.status = 'interrupted';
      lastTurn.endedAt = state.updatedAt;
      runStatus = 'stopped';
    }
  } else if (lastTurn.status === 'failed') {
    runStatus = 'error';
  } else if (lastTurn.status === 'interrupted') {
    runStatus = 'stopped';
  } else {
    runStatus = 'idle';
  }

  const firstPrompt = state.turns.find((t) => t.prompt && !t.prompt.startsWith('('))?.prompt;
  const title = firstPrompt ? firstLine(firstPrompt, 58) : `Codex ${sessionId.slice(0, 8)}`;

  return {
    id: `ext-${sessionId}`,
    source: 'external',
    rolloutPath: state.filePath,
    gitBranch: state.gitBranch ?? detectGitBranch(state.cwd),
    executor: 'codex',
    title,
    cwd: state.cwd,
    sandbox: state.sandbox,
    model: state.model,
    sessionId,
    status: runStatus,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    lastSeq: state.seq,
    turns: state.turns,
  };
}

export function parseRolloutFile(
  filePath: string,
  activeWindowMs = 10 * 60 * 1000,
): Run | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  const state = createInitialState(filePath, stat);
  advanceIncrementalState(state, stat);
  if (state.partialLine.trim()) {
    applyRolloutLine(state, state.partialLine);
    state.partialLine = '';
  }
  return materializeRun(state, activeWindowMs);
}

export class CodexSessionScanner {
  private readonly sessionsDir: string;
  private readonly maxSessions: number;
  private readonly activeWindowMs: number;
  private readonly summaryCache = new Map<string, CachedSummary>();
  private readonly incrementalCache = new Map<string, IncrementalState>();
  private readonly idToFile = new Map<string, string>();

  constructor(options: CodexSessionScannerOptions = {}) {
    this.sessionsDir = options.sessionsDir ?? defaultSessionsDir();
    this.maxSessions = options.maxSessions ?? 20;
    this.activeWindowMs = options.activeWindowMs ?? 10 * 60 * 1000;
  }

  private discoverCandidateFiles(): Array<{ filePath: string; stat: fs.Stats }> {
    if (!fs.existsSync(this.sessionsDir)) return [];

    // Reverse-lexicographical walk (YYYY/MM/DD descending) stops early once enough recent files are found.
    const maxCollect = Math.max(this.maxSessions * 2, 32);
    const candidates: Array<{ filePath: string; stat: fs.Stats }> = [];

    const walk = (dir: string) => {
      if (candidates.length >= maxCollect) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      entries.sort((a, b) => b.name.localeCompare(a.name));

      for (const ent of entries) {
        if (candidates.length >= maxCollect) return;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          try {
            const stat = fs.statSync(full);
            if (stat.size > 0) {
              candidates.push({ filePath: full, stat });
            }
          } catch {
            // Skip vanished temp files.
          }
        }
      }
    };

    walk(this.sessionsDir);
    candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    return candidates.slice(0, this.maxSessions);
  }

  /** Fast Tier-1 scan: reads only head+tail windows of recent rollout files. */
  scanSummaries(excludeSessionIds?: Set<string>): RunSummary[] {
    const candidates = this.discoverCandidateFiles();
    const results: RunSummary[] = [];

    for (const { filePath, stat } of candidates) {
      const cached = this.summaryCache.get(filePath);
      let summary: RunSummary | null;
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        summary = cached.summary;
      } else {
        summary = parseSummaryFast(filePath, stat, this.activeWindowMs);
        this.summaryCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
      }

      if (!summary) continue;
      this.idToFile.set(summary.id, filePath);
      if (excludeSessionIds && summary.sessionId && excludeSessionIds.has(summary.sessionId)) {
        continue;
      }
      results.push(summary);
    }

    return results;
  }

  /** Tier-2 full parse with incremental byte-offset tailing for a single rollout file. */
  private loadFullFromFile(filePath: string): Run | null {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return null;
    }

    let state = this.incrementalCache.get(filePath);
    if (
      state &&
      state.cachedRun &&
      state.cachedSize === stat.size &&
      state.mtimeMs === stat.mtimeMs &&
      state.cachedRun.status !== 'running'
    ) {
      return state.cachedRun;
    }

    if (!state || stat.size < state.byteOffset) {
      state = createInitialState(filePath, stat);
      this.incrementalCache.set(filePath, state);
    }

    advanceIncrementalState(state, stat);
    const run = materializeRun(state, this.activeWindowMs);
    state.cachedSize = stat.size;
    state.cachedRun = run;
    if (run) {
      this.idToFile.set(run.id, filePath);
    }
    return run;
  }

  scan(excludeSessionIds?: Set<string>): Run[] {
    const summaries = this.scanSummaries(excludeSessionIds);
    const runs: Run[] = [];
    for (const summary of summaries) {
      const filePath = this.idToFile.get(summary.id);
      if (!filePath) continue;
      const run = this.loadFullFromFile(filePath);
      if (run) runs.push(run);
    }
    return runs;
  }

  getById(runId: string): Run | undefined {
    let filePath = this.idToFile.get(runId);
    if (!filePath) {
      this.scanSummaries();
      filePath = this.idToFile.get(runId);
    }
    if (!filePath) return undefined;
    return this.loadFullFromFile(filePath) ?? undefined;
  }
}
