import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAdapter } from '../src/server/adapters/codex-adapter.js';
import { RunManager } from '../src/server/run-manager.js';
import { RunStore } from '../src/server/run-store.js';

const MOCK_CODEX = path.resolve(import.meta.dirname, 'fixtures/mock-codex.mjs');

describe('RunManager', () => {
  const dirs: string[] = [];

  function createHarness() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-manager-'));
    dirs.push(dataDir);
    const store = new RunStore(dataDir);
    store.loadAll();
    const adapter = new CodexAdapter({
      command: process.execPath,
      baseArgs: [MOCK_CODEX],
      killGraceMs: 500,
    });
    const manager = new RunManager(store, adapter);
    return { manager, store, dataDir };
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('dispatches immediately, streams incremental events via pollRun, and resolves wait with digest', async () => {
    const { manager } = createHarness();
    const run = manager.dispatch({
      title: 'Implement feature',
      prompt: 'fast-task',
      cwd: os.tmpdir(),
      conversationId: 'conv-1',
    });

    expect(run.status).toBe('running');
    expect(run.turns).toHaveLength(1);
    expect(run.turns[0]!.sender).toBe('cat');

    const digest = await manager.wait(run.id, 10);
    expect(digest.timedOut).toBe(false);
    expect(digest.runStatus).toBe('idle');
    expect(digest.sessionId).toBe('mock-session-001');
    expect(digest.activeTurn?.status).toBe('completed');
    expect(digest.activeTurn?.finalReply).toContain('Completed fast-task');
    expect(digest.activeTurn?.filesTouched.map((f) => f.displayPath)).toContain('src/example.ts');

    const pollAll = manager.pollRun(run.id, 0);
    expect(pollAll.newEvents.length).toBeGreaterThan(2);
    const pollNone = manager.pollRun(run.id, pollAll.lastSeq);
    expect(pollNone.newEvents).toHaveLength(0);
  });

  it('returns a timedOut checkpoint from wait while a slow turn is still running', async () => {
    const { manager } = createHarness();
    const run = manager.dispatch({
      title: 'Slow job',
      prompt: 'slow-task',
      cwd: os.tmpdir(),
    });

    const checkpoint = await manager.wait(run.id, 0.25);
    expect(checkpoint.timedOut).toBe(true);
    expect(checkpoint.runStatus).toBe('running');
    expect(checkpoint.activeTurn?.status).toBe('running');

    manager.stop(run.id);
    const afterStop = await manager.wait(run.id, 5);
    expect(afterStop.runStatus).toBe('stopped');
    expect(afterStop.activeTurn?.status).toBe('interrupted');
  });

  it('queues a user Tell Dragon turn while running and reports it once in userInterventions', async () => {
    const { manager } = createHarness();
    const run = manager.dispatch({
      title: 'Queued test',
      prompt: 'medium-task',
      cwd: os.tmpdir(),
    });

    const { turn: userTurn } = manager.reply({
      runId: run.id,
      sender: 'user',
      prompt: 'fast-task user followup',
      mode: 'queue',
    });

    expect(userTurn.status).toBe('queued');
    expect(userTurn.sender).toBe('user');
    expect(userTurn.seenByCat).toBe(false);

    const digest1 = await manager.wait(run.id, 10);
    expect(digest1.runStatus).toBe('idle');
    expect(digest1.activeTurn?.index).toBe(2);
    expect(digest1.activeTurn?.finalReply).toContain('mock-session-001');
    expect(digest1.userInterventions).toHaveLength(1);
    expect(digest1.userInterventions[0]!.prompt).toBe('fast-task user followup');

    // Second wait should not re-report already-seen user interventions.
    const digest2 = await manager.wait(run.id, 5);
    expect(digest2.userInterventions).toHaveLength(0);
  });

  it('interrupts active turn and immediately redirects when mode is interrupt', async () => {
    const { manager } = createHarness();
    const run = manager.dispatch({
      title: 'Interrupt test',
      prompt: 'slow-task',
      cwd: os.tmpdir(),
    });

    await new Promise((r) => setTimeout(r, 120));

    const { turn: redirectTurn } = manager.reply({
      runId: run.id,
      sender: 'user',
      prompt: 'fast-task redirected',
      mode: 'interrupt',
    });

    expect(redirectTurn.index).toBe(2);

    const digest = await manager.wait(run.id, 10);
    expect(digest.runStatus).toBe('idle');
    const state = manager.getState(undefined, run.id);
    expect(state.activeRun?.turns[0]!.status).toBe('interrupted');
    expect(state.activeRun?.turns[1]!.status).toBe('completed');
    expect(state.activeRun?.turns[1]!.finalReply).toContain('Completed fast-task redirected');
  });

  it('captures failed turns cleanly with errorMessage', async () => {
    const { manager } = createHarness();
    const run = manager.dispatch({
      title: 'Failure test',
      prompt: 'fail-task',
      cwd: os.tmpdir(),
    });

    const digest = await manager.wait(run.id, 10);
    expect(digest.runStatus).toBe('error');
    expect(digest.activeTurn?.status).toBe('failed');
    expect(digest.activeTurn?.errorMessage).toContain('Simulated failure');
  });
});
