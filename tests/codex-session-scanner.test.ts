import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexSessionScanner, parseRolloutFile } from '../src/server/adapters/codex-session-scanner.js';

function writeRollout(rootDir: string, relPath: string, lines: unknown[]): string {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
  return fullPath;
}

describe('parseRolloutFile', () => {
  const dirs: string[] = [];

  function makeDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-rollout-'));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('parses a completed background Codex rollout with commands, reasoning, file diffs, tokens, and reply', () => {
    const dir = makeDir();
    const file = writeRollout(dir, '2026/12/23/rollout-2026-12-23T08-00-00-sess-111.jsonl', [
      {
        timestamp: '2026-12-23T12:00:00.000Z',
        type: 'session_meta',
        payload: { session_id: 'sess-111', cwd: '/workspace/proj', originator: 'codex_exec' },
      },
      {
        timestamp: '2026-12-23T12:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 't-1' },
      },
      {
        timestamp: '2026-12-23T12:00:01.100Z',
        type: 'event_msg',
        payload: {
          type: 'thread_settings_applied',
          thread_settings: { model: 'gpt-6.2-sol' },
        },
      },
      {
        timestamp: '2026-12-23T12:00:01.200Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            type: 'UserMessage',
            id: 'u-1',
            content: [{ type: 'text', text: 'Refactor router.ts and run unit tests' }],
          },
        },
      },
      {
        timestamp: '2026-12-23T12:00:02.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            type: 'Reasoning',
            id: 'r-1',
            summary_text: ['**Checking router tests first**'],
            raw_content: [],
          },
        },
      },
      {
        timestamp: '2026-12-23T12:00:03.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            type: 'CommandExecution',
            id: 'c-1',
            command: ['/bin/zsh', '-lc', 'npm test -- router'],
            exit_code: 0,
            aggregated_output: '8 passed\n',
          },
        },
      },
      {
        timestamp: '2026-12-23T12:00:04.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            type: 'FileChange',
            id: 'f-1',
            changes: {
              '/workspace/proj/src/router.ts': {
                type: 'update',
                unified_diff: '@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n',
              },
            },
          },
        },
      },
      {
        timestamp: '2026-12-23T12:00:05.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            type: 'AgentMessage',
            id: 'm-1',
            content: [{ type: 'Text', text: 'Refactored router.ts; 8/8 tests pass.' }],
          },
        },
      },
      {
        timestamp: '2026-12-23T12:00:05.500Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 4200, cached_input_tokens: 1000, output_tokens: 180 },
          },
        },
      },
      {
        timestamp: '2026-12-23T12:00:06.000Z',
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          turn_id: 't-1',
          last_agent_message: 'Refactored router.ts; 8/8 tests pass.',
        },
      },
    ]);

    const run = parseRolloutFile(file);
    expect(run).not.toBeNull();
    expect(run!.id).toBe('ext-sess-111');
    expect(run!.source).toBe('external');
    expect(run!.sessionId).toBe('sess-111');
    expect(run!.cwd).toBe('/workspace/proj');
    expect(run!.model).toBe('gpt-6.2-sol');
    expect(run!.status).toBe('idle');
    expect(run!.title).toContain('Refactor router.ts');
    expect(run!.turns).toHaveLength(1);

    const t = run!.turns[0]!;
    expect(t.status).toBe('completed');
    expect(t.finalReply).toBe('Refactored router.ts; 8/8 tests pass.');
    expect(t.tokenUsage).toEqual({
      inputTokens: 4200,
      cachedInputTokens: 1000,
      outputTokens: 180,
      reasoningOutputTokens: undefined,
    });
    expect(t.filesTouched).toEqual([
      {
        path: '/workspace/proj/src/router.ts',
        displayPath: 'src/router.ts',
        action: 'modified',
        additions: 2,
        deletions: 1,
      },
    ]);
    const cmdEvt = t.events.find((e) => e.kind === 'command');
    expect(cmdEvt?.command).toBe('npm test -- router');
    expect(cmdEvt?.exitCode).toBe(0);
    const fcEvt = t.events.find((e) => e.kind === 'file_change');
    expect(fcEvt?.detail).toContain('+const c = 4;');
  });

  it('marks an in-progress rollout with recent activity as running and picks up appended lines', () => {
    const dir = makeDir();
    const file = writeRollout(dir, '2026/12/23/rollout-2026-12-23T09-00-00-sess-live.jsonl', [
      {
        timestamp: new Date().toISOString(),
        type: 'session_meta',
        payload: { session_id: 'sess-live', cwd: '/workspace/live' },
      },
      {
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 't-live' },
      },
      {
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-live',
          item: {
            type: 'UserMessage',
            id: 'u-live',
            content: [{ type: 'text', text: 'Investigate flaky CI job' }],
          },
        },
      },
    ]);

    const scanner = new CodexSessionScanner({ sessionsDir: dir, maxSessions: 10 });
    const runs1 = scanner.scan();
    expect(runs1).toHaveLength(1);
    expect(runs1[0]!.status).toBe('running');
    expect(runs1[0]!.turns[0]!.status).toBe('running');

    // Append completion event and verify live update on next scan
    fs.appendFileSync(
      file,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 't-live', last_agent_message: 'CI fixed!' },
      })}\n`,
      'utf8',
    );

    const runs2 = scanner.scan();
    expect(runs2[0]!.status).toBe('idle');
    expect(runs2[0]!.turns[0]!.status).toBe('completed');
    expect(runs2[0]!.turns[0]!.finalReply).toBe('CI fixed!');
  });
});
