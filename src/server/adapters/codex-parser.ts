import path from 'node:path';
import type { FileTouch, TokenUsage, TraceEvent } from '../../shared/types.js';

export const MAX_EVENT_DETAIL_BYTES = 64 * 1024;

export type TraceEventPayload = Omit<TraceEvent, 'seq' | 'turnId' | 'ts'>;

export interface ParsedCodexSignal {
  sessionId?: string;
  event?: TraceEventPayload;
  finalReply?: string;
  tokenUsage?: TokenUsage;
  turnFailedMessage?: string;
}

export function truncateDetail(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= MAX_EVENT_DETAIL_BYTES) return text;
  const dropped = buf.byteLength - MAX_EVENT_DETAIL_BYTES;
  const tail = buf.subarray(buf.byteLength - MAX_EVENT_DETAIL_BYTES).toString('utf8');
  return `[truncated ${dropped} bytes — showing tail]\n${tail}`;
}

function firstLine(text: string, maxLen = 140): string {
  const clean = text.trim().split(/\r?\n/)[0] ?? '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function normalizeAction(raw: unknown): FileTouch['action'] {
  if (typeof raw !== 'string') return 'unknown';
  const lower = raw.toLowerCase();
  if (lower === 'add' || lower === 'create' || lower === 'created' || lower === 'new') {
    return 'created';
  }
  if (lower === 'update' || lower === 'modify' || lower === 'modified' || lower === 'edit') {
    return 'modified';
  }
  if (lower === 'delete' || lower === 'deleted' || lower === 'remove' || lower === 'removed') {
    return 'deleted';
  }
  return 'unknown';
}

function toFileTouch(raw: unknown, cwd: string): FileTouch | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const rawPath = typeof rec.path === 'string' ? rec.path : undefined;
  if (!rawPath) return null;

  const absPath = path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(cwd, rawPath);
  const rel = path.relative(cwd, absPath);
  const displayPath = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : absPath;

  const touch: FileTouch = {
    path: absPath,
    displayPath,
    action: normalizeAction(rec.kind ?? rec.action ?? rec.type),
  };
  if (typeof rec.additions === 'number') touch.additions = rec.additions;
  if (typeof rec.deletions === 'number') touch.deletions = rec.deletions;
  return touch;
}

function asItemStatus(
  eventType: string,
  itemStatus: unknown,
  exitCode?: number,
): TraceEvent['status'] {
  if (itemStatus === 'failed' || (typeof exitCode === 'number' && exitCode !== 0)) {
    return 'failed';
  }
  if (eventType === 'item.completed' || itemStatus === 'completed') return 'completed';
  return 'in_progress';
}

function parseItemEvent(eventType: string, item: Record<string, unknown>, cwd: string): ParsedCodexSignal {
  const itemId = typeof item.id === 'string' ? item.id : undefined;
  const itemType = typeof item.type === 'string' ? item.type : 'unknown';

  if (itemType === 'reasoning') {
    const text = typeof item.text === 'string' ? item.text : '';
    return {
      event: {
        kind: 'reasoning',
        itemId,
        status: asItemStatus(eventType, item.status),
        summary: firstLine(text || 'Reasoning…'),
        detail: truncateDetail(text),
      },
    };
  }

  if (itemType === 'command_execution') {
    const command = typeof item.command === 'string' ? item.command : '';
    const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
    const output =
      typeof item.aggregated_output === 'string'
        ? item.aggregated_output
        : typeof item.output === 'string'
          ? item.output
          : undefined;
    const status = asItemStatus(eventType, item.status, exitCode);
    const suffix =
      status === 'in_progress'
        ? ' (running)'
        : exitCode !== undefined
          ? ` (exit ${exitCode})`
          : '';
    return {
      event: {
        kind: 'command',
        itemId,
        status,
        command,
        exitCode,
        summary: `${firstLine(command || 'command', 110)}${suffix}`,
        detail: truncateDetail(output),
      },
    };
  }

  if (itemType === 'file_change') {
    const rawChanges = Array.isArray(item.changes) ? item.changes : [];
    const files = rawChanges
      .map((entry) => toFileTouch(entry, cwd))
      .filter((entry): entry is FileTouch => entry !== null);
    const names = files.map((f) => f.displayPath);
    const summary =
      names.length === 0
        ? 'File changes'
        : names.length <= 3
          ? `Changed ${names.join(', ')}`
          : `Changed ${names.slice(0, 3).join(', ')} (+${names.length - 3} more)`;

    return {
      event: {
        kind: 'file_change',
        itemId,
        status: asItemStatus(eventType, item.status),
        summary,
        files,
      },
    };
  }

  if (itemType === 'agent_message') {
    const text = typeof item.text === 'string' ? item.text : '';
    return {
      finalReply: eventType === 'item.completed' ? text : undefined,
      event: {
        kind: 'agent_message',
        itemId,
        status: asItemStatus(eventType, item.status),
        summary: firstLine(text || 'Dragon reply'),
        detail: truncateDetail(text),
      },
    };
  }

  if (itemType === 'error') {
    const message =
      typeof item.message === 'string'
        ? item.message
        : typeof item.text === 'string'
          ? item.text
          : 'Codex warning';
    return {
      event: {
        kind: 'error',
        itemId,
        status: 'completed',
        summary: firstLine(message),
        detail: truncateDetail(message),
      },
    };
  }

  return {
    event: {
      kind: 'raw',
      itemId,
      status: asItemStatus(eventType, item.status),
      summary: `${eventType}: ${itemType}`,
      detail: truncateDetail(JSON.stringify(item, null, 2)),
    },
  };
}

export function parseCodexLine(line: string, cwd: string): ParsedCodexSignal {
  const trimmed = line.trim();
  if (!trimmed) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      event: {
        kind: 'raw',
        summary: firstLine(trimmed),
        detail: truncateDetail(trimmed),
      },
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      event: {
        kind: 'raw',
        summary: String(parsed),
      },
    };
  }

  const obj = parsed as Record<string, unknown>;
  const type = typeof obj.type === 'string' ? obj.type : '';

  if (type === 'thread.started') {
    const sessionId =
      typeof obj.thread_id === 'string'
        ? obj.thread_id
        : typeof obj.session_id === 'string'
          ? obj.session_id
          : undefined;
    return {
      sessionId,
      event: {
        kind: 'status',
        status: 'completed',
        summary: sessionId ? `Session ${sessionId.slice(0, 8)} started` : 'Session started',
      },
    };
  }

  if (type === 'turn.started') {
    return {
      event: {
        kind: 'status',
        status: 'in_progress',
        summary: 'Dragon turn started',
      },
    };
  }

  if (
    (type === 'item.started' || type === 'item.updated' || type === 'item.completed') &&
    obj.item &&
    typeof obj.item === 'object'
  ) {
    return parseItemEvent(type, obj.item as Record<string, unknown>, cwd);
  }

  if (type === 'turn.completed') {
    const rawUsage = obj.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : undefined;
    const tokenUsage: TokenUsage | undefined = rawUsage
      ? {
          inputTokens: typeof rawUsage.input_tokens === 'number' ? rawUsage.input_tokens : undefined,
          outputTokens: typeof rawUsage.output_tokens === 'number' ? rawUsage.output_tokens : undefined,
          cachedInputTokens:
            typeof rawUsage.cached_input_tokens === 'number' ? rawUsage.cached_input_tokens : undefined,
          reasoningOutputTokens:
            typeof rawUsage.reasoning_output_tokens === 'number'
              ? rawUsage.reasoning_output_tokens
              : undefined,
        }
      : undefined;
    const total = (tokenUsage?.inputTokens ?? 0) + (tokenUsage?.outputTokens ?? 0);
    return {
      tokenUsage,
      event: {
        kind: 'usage',
        status: 'completed',
        summary: total > 0 ? `Turn completed (${total.toLocaleString('en-US')} tokens)` : 'Turn completed',
      },
    };
  }

  if (type === 'turn.failed' || type === 'error') {
    const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : undefined;
    const message =
      (errObj && typeof errObj.message === 'string' ? errObj.message : undefined) ??
      (typeof obj.message === 'string' ? obj.message : undefined) ??
      'Codex turn failed';
    return {
      turnFailedMessage: type === 'turn.failed' ? message : undefined,
      event: {
        kind: 'error',
        status: 'failed',
        summary: firstLine(message),
        detail: truncateDetail(message),
      },
    };
  }

  return {
    event: {
      kind: 'raw',
      summary: type ? `Event: ${type}` : firstLine(trimmed),
      detail: truncateDetail(JSON.stringify(obj, null, 2)),
    },
  };
}
