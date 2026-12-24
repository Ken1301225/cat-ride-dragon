import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileTouch, Run, SandboxMode, TokenUsage, TraceEvent, Turn } from '../../shared/types.js';
import { detectGitBranch } from '../git-diff.js';
import { truncateDetail } from './codex-parser.js';

export interface CodexSessionScannerOptions {
  sessionsDir?: string;
  maxSessions?: number;
  activeWindowMs?: number;
}

interface CachedRollout {
  mtimeMs: number;
  size: number;
  run: Run | null;
}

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

export function parseRolloutFile(
  filePath: string,
  activeWindowMs = 10 * 60 * 1000,
): Run | null {
  let stat: fs.Stats;
  let raw: string;
  try {
    stat = fs.statSync(filePath);
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  let sessionId = '';
  let cwd = process.cwd();
  let model: string | undefined;
  let sandbox: SandboxMode = 'workspace-write';
  let createdAt = new Date(stat.birthtimeMs || stat.mtimeMs).toISOString();
  let updatedAt = new Date(stat.mtimeMs).toISOString();

  const turns: Turn[] = [];
  let seq = 0;
  let currentTurn: Turn | null = null;

  const ensureTurn = (ts: string, initialPrompt = '(Background Codex turn)'): Turn => {
    if (currentTurn) return currentTurn;
    const index = turns.length + 1;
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
    turns.push(turn);
    currentTurn = turn;
    return turn;
  };

  const pushEvent = (turn: Turn, ts: string, evt: Omit<TraceEvent, 'seq' | 'turnId' | 'ts'>) => {
    seq += 1;
    turn.events.push({
      seq,
      turnId: turn.id,
      ts,
      ...evt,
    });
    updatedAt = ts;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = typeof obj.timestamp === 'string' ? obj.timestamp : updatedAt;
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

    if (topType !== 'event_msg' || !payload) continue;
    const evType = typeof payload.type === 'string' ? payload.type : '';

    if (evType === 'thread_settings_applied') {
      const settings =
        payload.thread_settings && typeof payload.thread_settings === 'object'
          ? (payload.thread_settings as Record<string, unknown>)
          : undefined;
      if (settings && typeof settings.model === 'string') model = settings.model;
      continue;
    }

    if (evType === 'task_started') {
      // Start a fresh turn for each task_started
      currentTurn = null;
      const turn = ensureTurn(ts, '(Waiting for prompt…)');
      pushEvent(turn, ts, {
        kind: 'status',
        status: 'in_progress',
        summary: 'Background Codex turn started',
      });
      continue;
    }

    if (evType === 'item_completed' && payload.item && typeof payload.item === 'object') {
      const item = payload.item as Record<string, unknown>;
      const itemType = typeof item.type === 'string' ? item.type : '';
      const itemId = typeof item.id === 'string' ? item.id : undefined;

      if (itemType === 'UserMessage') {
        const text = extractTextFromContent(item.content);
        const turn = ensureTurn(ts, text || '(Background prompt)');
        if (text) {
          turn.prompt = text;
        }
        continue;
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
          const turn = ensureTurn(ts);
          pushEvent(turn, ts, {
            kind: 'reasoning',
            itemId,
            status: 'completed',
            summary: firstLine(body),
            detail: truncateDetail(body),
          });
        }
        continue;
      }

      if (itemType === 'CommandExecution') {
        const turn = ensureTurn(ts);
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
        pushEvent(turn, ts, {
          kind: 'command',
          itemId,
          status: failed ? 'failed' : 'completed',
          command,
          exitCode,
          summary: `${firstLine(command || 'command', 110)}${exitCode !== undefined ? ` (exit ${exitCode})` : ''}`,
          detail: truncateDetail(output),
        });
        continue;
      }

      if (itemType === 'FileChange') {
        const turn = ensureTurn(ts);
        const files: FileTouch[] = [];
        const diffs: string[] = [];

        const rawChanges = item.changes;
        if (rawChanges && typeof rawChanges === 'object' && !Array.isArray(rawChanges)) {
          for (const [rawPath, changeVal] of Object.entries(rawChanges as Record<string, unknown>)) {
            const rec =
              changeVal && typeof changeVal === 'object'
                ? (changeVal as Record<string, unknown>)
                : {};
            const absPath = path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(cwd, rawPath);
            const rel = path.relative(cwd, absPath);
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
        pushEvent(turn, ts, {
          kind: 'file_change',
          itemId,
          status: 'completed',
          summary,
          files,
          detail: diffs.length > 0 ? truncateDetail(diffs.join('\n')) : undefined,
        });
        continue;
      }

      if (itemType === 'AgentMessage') {
        const text = extractTextFromContent(item.content);
        if (text) {
          const turn = ensureTurn(ts);
          turn.finalReply = text;
          pushEvent(turn, ts, {
            kind: 'agent_message',
            itemId,
            status: 'completed',
            summary: firstLine(text),
            detail: truncateDetail(text),
          });
        }
        continue;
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
      const targetTurn: Turn | undefined = currentTurn ?? turns[turns.length - 1];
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
      continue;
    }

    if (evType === 'task_complete') {
      const turn = ensureTurn(ts);
      if (typeof payload.last_agent_message === 'string' && payload.last_agent_message.trim()) {
        turn.finalReply = payload.last_agent_message;
      }
      turn.status = 'completed';
      turn.endedAt = ts;
      const total =
        (turn.tokenUsage?.inputTokens ?? 0) + (turn.tokenUsage?.outputTokens ?? 0);
      pushEvent(turn, ts, {
        kind: 'usage',
        status: 'completed',
        summary: total > 0 ? `Turn completed (${total.toLocaleString('en-US')} tokens)` : 'Turn completed',
      });
      currentTurn = null;
      continue;
    }

    if (evType === 'turn_aborted') {
      const turn = ensureTurn(ts);
      turn.status = 'interrupted';
      turn.endedAt = ts;
      const reason = typeof payload.reason === 'string' ? payload.reason : 'interrupted';
      pushEvent(turn, ts, {
        kind: 'status',
        status: 'failed',
        summary: `Turn aborted (${reason})`,
      });
      currentTurn = null;
    }
  }

  if (!sessionId) {
    const match = path.basename(filePath).match(/([0-9a-f-]{8,})\.jsonl$/i);
    sessionId = match?.[1] ?? path.basename(filePath, '.jsonl');
  }

  if (turns.length === 0) return null;

  const lastTurn = turns[turns.length - 1]!;
  const recentlyModified = Date.now() - stat.mtimeMs <= activeWindowMs;

  let runStatus: Run['status'];
  if (lastTurn.status === 'running') {
    if (recentlyModified) {
      runStatus = 'running';
    } else {
      lastTurn.status = 'interrupted';
      lastTurn.endedAt = updatedAt;
      runStatus = 'stopped';
    }
  } else if (lastTurn.status === 'failed') {
    runStatus = 'error';
  } else if (lastTurn.status === 'interrupted') {
    runStatus = 'stopped';
  } else {
    runStatus = 'idle';
  }

  const firstPrompt = turns.find((t) => t.prompt && !t.prompt.startsWith('('))?.prompt;
  const title = firstPrompt ? firstLine(firstPrompt, 58) : `Codex ${sessionId.slice(0, 8)}`;

  return {
    id: `ext-${sessionId}`,
    source: 'external',
    rolloutPath: filePath,
    gitBranch: detectGitBranch(cwd),
    executor: 'codex',
    title,
    cwd,
    sandbox,
    model,
    sessionId,
    status: runStatus,
    createdAt,
    updatedAt,
    lastSeq: seq,
    turns,
  };
}

export class CodexSessionScanner {
  private readonly sessionsDir: string;
  private readonly maxSessions: number;
  private readonly activeWindowMs: number;
  private readonly cache = new Map<string, CachedRollout>();

  constructor(options: CodexSessionScannerOptions = {}) {
    this.sessionsDir = options.sessionsDir ?? defaultSessionsDir();
    this.maxSessions = options.maxSessions ?? 20;
    this.activeWindowMs = options.activeWindowMs ?? 10 * 60 * 1000;
  }

  scan(excludeSessionIds?: Set<string>): Run[] {
    if (!fs.existsSync(this.sessionsDir)) return [];

    const candidates: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          try {
            const st = fs.statSync(full);
            candidates.push({ filePath: full, mtimeMs: st.mtimeMs, size: st.size });
          } catch {
            // Skip vanished temp files.
          }
        }
      }
    };

    walk(this.sessionsDir);
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const results: Run[] = [];
    for (const item of candidates.slice(0, this.maxSessions)) {
      const cached = this.cache.get(item.filePath);
      let run: Run | null;
      if (cached && cached.mtimeMs === item.mtimeMs && cached.size === item.size) {
        run = cached.run;
      } else {
        run = parseRolloutFile(item.filePath, this.activeWindowMs);
        this.cache.set(item.filePath, { mtimeMs: item.mtimeMs, size: item.size, run });
      }

      if (!run) continue;
      if (excludeSessionIds && run.sessionId && excludeSessionIds.has(run.sessionId)) {
        continue;
      }
      results.push(run);
    }

    return results;
  }

  getById(runId: string): Run | undefined {
    const runs = this.scan();
    return runs.find((r) => r.id === runId);
  }
}
