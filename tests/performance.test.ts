import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAdapter } from '../src/server/adapters/codex-adapter.js';
import { CodexSessionScanner } from '../src/server/adapters/codex-session-scanner.js';
import { detectGitBranch } from '../src/server/git-diff.js';
import { RunManager } from '../src/server/run-manager.js';
import { RunStore } from '../src/server/run-store.js';

describe('Performance optimizations', () => {
  const dirs: string[] = [];

  function makeDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('detectGitBranch reads regular repos and git worktrees without spawning git', () => {
    const repo = makeDir('crd-wt-repo-');
    const wtDir = path.join(makeDir('crd-wt-parent-'), 'wt-branch');

    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });
    execFileSync('git', ['worktree', 'add', '-b', 'feat/worktree-fast', wtDir], { cwd: repo });

    const t0 = performance.now();
    expect(detectGitBranch(repo)).toBe('main');
    expect(detectGitBranch(wtDir)).toBe('feat/worktree-fast');
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(50);
  });

  it('scanSummaries scans 20 multi-megabyte rollouts quickly by reading only head + tail', () => {
    const sessionsDir = makeDir('crd-big-sessions-');
    const filler = JSON.stringify({
      timestamp: '2026-12-23T12:00:02.000Z',
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'CommandExecution', id: 'c', command: 'echo x', aggregated_output: 'X'.repeat(4000) },
      },
    });
    const fillerChunk = `${Array.from({ length: 120 }, () => filler).join('\n')}\n`; // ~500 KB per file

    for (let i = 0; i < 20; i++) {
      const file = path.join(
        sessionsDir,
        '2026',
        '12',
        String(10 + (i % 14)).padStart(2, '0'),
        `rollout-2026-12-23T08-00-${String(i).padStart(2, '0')}-sess-${i}.jsonl`,
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const head = [
        JSON.stringify({
          timestamp: '2026-12-23T12:00:00.000Z',
          type: 'session_meta',
          payload: { session_id: `sess-${i}`, cwd: os.tmpdir() },
        }),
        JSON.stringify({
          timestamp: '2026-12-23T12:00:01.000Z',
          type: 'event_msg',
          payload: { type: 'task_started', turn_id: `t-${i}` },
        }),
        JSON.stringify({
          timestamp: '2026-12-23T12:00:01.500Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: `Big task ${i}` }] },
          },
        }),
      ].join('\n');
      const tail = JSON.stringify({
        timestamp: '2026-12-23T12:05:00.000Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: `t-${i}`, last_agent_message: `Done ${i}` },
      });
      fs.writeFileSync(file, `${head}\n${fillerChunk}${tail}\n`, 'utf8');
    }

    const scanner = new CodexSessionScanner({ sessionsDir, maxSessions: 20 });
    const t0 = performance.now();
    const summaries = scanner.scanSummaries();
    const elapsed = performance.now() - t0;

    expect(summaries).toHaveLength(20);
    expect(summaries.some((s) => s.title === 'Big task 19')).toBe(true);
    expect(summaries.every((s) => s.status === 'idle')).toBe(true);
    // Reading head+tail of 20 x 500KB files (= 10MB total) must finish well under 150ms
    expect(elapsed).toBeLessThan(150);
  });

  it('tails newly appended rollout lines incrementally without losing seq monotonicity', () => {
    const sessionsDir = makeDir('crd-tail-sessions-');
    const file = path.join(sessionsDir, '2026/12/23/rollout-live-tail.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'session_meta',
          payload: { session_id: 'tail-001', cwd: os.tmpdir() },
        }),
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'event_msg',
          payload: { type: 'task_started', turn_id: 't1' },
        }),
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Watch tail' }] },
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const scanner = new CodexSessionScanner({ sessionsDir, maxSessions: 10 });
    const run1 = scanner.getById('ext-tail-001');
    expect(run1).toBeDefined();
    expect(run1!.status).toBe('running');
    const seq1 = run1!.lastSeq;

    // Append a command and task_complete
    fs.appendFileSync(
      file,
      [
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'cmd-1',
              command: ['bash', '-lc', 'echo tailed'],
              exit_code: 0,
              aggregated_output: 'tailed\n',
            },
          },
        }),
        JSON.stringify({
          timestamp: new Date().toISOString(),
          type: 'event_msg',
          payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'Tailed answer' },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const run2 = scanner.getById('ext-tail-001');
    expect(run2).toBeDefined();
    expect(run2!.status).toBe('idle');
    expect(run2!.lastSeq).toBeGreaterThan(seq1);
    expect(run2!.turns[0]!.finalReply).toBe('Tailed answer');
    expect(run2!.turns[0]!.events.some((e) => e.kind === 'command' && e.command === 'echo tailed')).toBe(true);
  });

  it('slims large command details on initial getState, hydrates via getEventDetail, and short-circuits unchanged polls', () => {
    const sessionsDir = makeDir('crd-slim-sessions-');
    const dataDir = makeDir('crd-slim-data-');
    const file = path.join(sessionsDir, '2026/12/25/rollout-heavy.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });

    const hugeOutput = 'LOG_LINE_0123456789\n'.repeat(400); // ~8 KB
    fs.writeFileSync(
      file,
      [
        JSON.stringify({
          timestamp: '2026-12-25T10:00:00.000Z',
          type: 'session_meta',
          payload: { session_id: 'heavy-001', cwd: os.tmpdir() },
        }),
        JSON.stringify({
          timestamp: '2026-12-25T10:00:01.000Z',
          type: 'event_msg',
          payload: { type: 'task_started', turn_id: 't1' },
        }),
        JSON.stringify({
          timestamp: '2026-12-25T10:00:01.200Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Run heavy test' }] },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-25T10:00:02.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'cmd-heavy',
              command: ['bash', '-lc', 'npm test'],
              exit_code: 0,
              aggregated_output: hugeOutput,
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-25T10:00:03.000Z',
          type: 'event_msg',
          payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'All green' },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const store = new RunStore(dataDir);
    const scanner = new CodexSessionScanner({ sessionsDir, maxSessions: 10 });
    const manager = new RunManager(store, new CodexAdapter(), scanner);

    const snap = manager.getState(undefined, 'ext-heavy-001', { maxTurns: 12, slimDetails: true });
    expect(snap.activeRun).not.toBeNull();
    expect(snap.stateSignature).toBeTruthy();

    const cmdEvt = snap.activeRun!.turns[0]!.events.find((e) => e.kind === 'command');
    expect(cmdEvt).toBeDefined();
    expect(cmdEvt!.detail).toBeUndefined();
    expect(cmdEvt!.hasDetail).toBe(true);

    // Lazy detail fetch returns full stdout on demand
    const detailRes = manager.getEventDetail('ext-heavy-001', cmdEvt!.seq);
    expect(detailRes.detail).toContain('LOG_LINE_0123456789');

    // Unchanged poll short-circuits with zero turn/summary cloning
    const poll = manager.pollRun('ext-heavy-001', snap.activeRun!.lastSeq, snap.stateSignature);
    expect(poll.unchanged).toBe(true);
    expect(poll.newEvents).toHaveLength(0);
    expect(poll.run).toBeUndefined();
    expect(poll.runs).toBeUndefined();
  });
});
