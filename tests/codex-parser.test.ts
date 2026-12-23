import { describe, expect, it } from 'vitest';
import { parseCodexLine, MAX_EVENT_DETAIL_BYTES } from '../src/server/adapters/codex-parser.js';

describe('parseCodexLine', () => {
  const cwd = '/workspace/demo';

  it('extracts thread_id from thread.started', () => {
    const line = JSON.stringify({
      type: 'thread.started',
      thread_id: '01a2a2e4-980b-7022-87e5-02ae4248b3fa',
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.sessionId).toBe('01a2a2e4-980b-7022-87e5-02ae4248b3fa');
    expect(parsed.event?.kind).toBe('status');
    expect(parsed.event?.summary).toContain('Session');
  });

  it('parses reasoning items', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_r1',
        type: 'reasoning',
        text: 'Inspecting auth middleware before refactoring.',
      },
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.event).toMatchObject({
      kind: 'reasoning',
      itemId: 'item_r1',
      status: 'completed',
      summary: 'Inspecting auth middleware before refactoring.',
      detail: 'Inspecting auth middleware before refactoring.',
    });
  });

  it('parses command_execution started and completed items with exit code and output', () => {
    const started = parseCodexLine(
      JSON.stringify({
        type: 'item.started',
        item: {
          id: 'item_c1',
          type: 'command_execution',
          command: 'npm test',
          status: 'in_progress',
        },
      }),
      cwd,
    );

    expect(started.event).toMatchObject({
      kind: 'command',
      itemId: 'item_c1',
      status: 'in_progress',
      command: 'npm test',
    });

    const completed = parseCodexLine(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_c1',
          type: 'command_execution',
          command: 'npm test',
          aggregated_output: '12 passed\n',
          exit_code: 0,
          status: 'completed',
        },
      }),
      cwd,
    );

    expect(completed.event).toMatchObject({
      kind: 'command',
      itemId: 'item_c1',
      status: 'completed',
      command: 'npm test',
      exitCode: 0,
      detail: '12 passed\n',
    });
  });

  it('parses file_change items and resolves relative paths against cwd', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_f1',
        type: 'file_change',
        changes: [
          { path: 'src/auth.ts', kind: 'update' },
          { path: '/workspace/demo/tests/auth.test.ts', kind: 'add' },
          { path: 'old.ts', kind: 'delete' },
        ],
        status: 'completed',
      },
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.event?.kind).toBe('file_change');
    expect(parsed.event?.files).toEqual([
      { path: '/workspace/demo/src/auth.ts', displayPath: 'src/auth.ts', action: 'modified' },
      { path: '/workspace/demo/tests/auth.test.ts', displayPath: 'tests/auth.test.ts', action: 'created' },
      { path: '/workspace/demo/old.ts', displayPath: 'old.ts', action: 'deleted' },
    ]);
  });

  it('parses agent_message and extracts finalReply', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_2',
        type: 'agent_message',
        text: 'Refactored auth middleware and verified 12/12 tests pass.',
      },
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.finalReply).toBe('Refactored auth middleware and verified 12/12 tests pass.');
    expect(parsed.event).toMatchObject({
      kind: 'agent_message',
      itemId: 'item_2',
      status: 'completed',
    });
  });

  it('treats non-fatal config warning error items as trace errors without failing the turn', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_0',
        type: 'error',
        message: 'Codex is ignoring 2 unrecognized configuration settings.',
      },
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.turnFailedMessage).toBeUndefined();
    expect(parsed.event).toMatchObject({
      kind: 'error',
      itemId: 'item_0',
      summary: 'Codex is ignoring 2 unrecognized configuration settings.',
    });
  });

  it('extracts token usage from turn.completed', () => {
    const line = JSON.stringify({
      type: 'turn.completed',
      usage: {
        input_tokens: 14658,
        cached_input_tokens: 10240,
        output_tokens: 42,
        reasoning_output_tokens: 15,
      },
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.tokenUsage).toEqual({
      inputTokens: 14658,
      cachedInputTokens: 10240,
      outputTokens: 42,
      reasoningOutputTokens: 15,
    });
    expect(parsed.event?.kind).toBe('usage');
  });

  it('extracts turnFailedMessage from turn.failed', () => {
    const line = JSON.stringify({
      type: 'turn.failed',
      error: { message: 'Authentication expired' },
    });

    const parsed = parseCodexLine(line, cwd);

    expect(parsed.turnFailedMessage).toBe('Authentication expired');
    expect(parsed.event).toMatchObject({
      kind: 'error',
      status: 'failed',
      summary: 'Authentication expired',
    });
  });

  it('falls back to raw event for unknown JSON shapes and malformed lines', () => {
    const unknown = parseCodexLine(JSON.stringify({ type: 'future.event', foo: 1 }), cwd);
    expect(unknown.event?.kind).toBe('raw');
    expect(unknown.event?.summary).toContain('future.event');

    const malformed = parseCodexLine('not valid json output', cwd);
    expect(malformed.event?.kind).toBe('raw');
    expect(malformed.event?.summary).toBe('not valid json output');
  });

  it('caps oversized command output to MAX_EVENT_DETAIL_BYTES keeping the tail', () => {
    const huge = 'A'.repeat(MAX_EVENT_DETAIL_BYTES + 5000) + 'TAIL_MARKER';
    const parsed = parseCodexLine(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_big',
          type: 'command_execution',
          command: 'cat huge.log',
          aggregated_output: huge,
          exit_code: 0,
        },
      }),
      cwd,
    );

    expect(parsed.event?.detail).toBeDefined();
    expect(Buffer.byteLength(parsed.event!.detail!, 'utf8')).toBeLessThanOrEqual(
      MAX_EVENT_DETAIL_BYTES + 200,
    );
    expect(parsed.event!.detail).toContain('[truncated');
    expect(parsed.event!.detail).toContain('TAIL_MARKER');
  });
});
