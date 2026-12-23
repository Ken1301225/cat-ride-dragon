import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RunStore } from '../src/server/run-store.js';
import type { Run } from '../src/shared/types.js';

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run-test-1',
    conversationId: 'conv-1',
    executor: 'codex',
    title: 'Fix auth bug',
    cwd: '/workspace/app',
    sandbox: 'workspace-write',
    status: 'idle',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T10:00:05.000Z',
    lastSeq: 1,
    turns: [
      {
        id: 'turn-1',
        index: 1,
        sender: 'cat',
        prompt: 'Fix the auth bug',
        status: 'completed',
        createdAt: '2026-12-23T10:00:00.000Z',
        startedAt: '2026-12-23T10:00:00.000Z',
        endedAt: '2026-12-23T10:00:05.000Z',
        finalReply: 'Done',
        filesTouched: [],
        events: [
          {
            seq: 1,
            turnId: 'turn-1',
            ts: '2026-12-23T10:00:05.000Z',
            kind: 'agent_message',
            summary: 'Done',
          },
        ],
        seenByCat: true,
      },
    ],
    ...overrides,
  };
}

describe('RunStore', () => {
  const tempDirs: string[] = [];

  function createTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-ride-dragon-store-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists runs atomically and reloads them in a fresh store instance', () => {
    const dir = createTempDir();
    const store1 = new RunStore(dir);
    const run = makeRun();

    store1.saveRun(run);

    const store2 = new RunStore(dir);
    store2.loadAll();

    const loaded = store2.getRun(run.id);
    expect(loaded).toEqual(run);
  });

  it('recovers orphaned running and queued turns on startup loadAll', () => {
    const dir = createTempDir();
    const store1 = new RunStore(dir);
    const orphaned = makeRun({
      id: 'run-orphan',
      status: 'running',
      lastSeq: 1,
      turns: [
        {
          id: 'turn-1',
          index: 1,
          sender: 'cat',
          prompt: 'Long running job',
          status: 'running',
          createdAt: '2026-12-23T10:00:00.000Z',
          startedAt: '2026-12-23T10:00:00.000Z',
          filesTouched: [],
          events: [],
          seenByCat: true,
        },
        {
          id: 'turn-2',
          index: 2,
          sender: 'user',
          prompt: 'Follow-up queued',
          status: 'queued',
          createdAt: '2026-12-23T10:00:02.000Z',
          filesTouched: [],
          events: [],
          seenByCat: false,
        },
      ],
    });
    store1.saveRun(orphaned);

    const store2 = new RunStore(dir);
    store2.loadAll();

    const recovered = store2.getRun('run-orphan')!;
    expect(recovered.status).toBe('stopped');
    expect(recovered.turns[0]!.status).toBe('interrupted');
    expect(recovered.turns[0]!.endedAt).toBeDefined();
    expect(recovered.turns[1]!.status).toBe('interrupted');
    expect(recovered.turns[0]!.events.some((e) => e.kind === 'status')).toBe(true);
  });

  it('lists runs filtered by conversationId sorted newest updatedAt first', () => {
    const dir = createTempDir();
    const store = new RunStore(dir);

    store.saveRun(makeRun({ id: 'run-old', conversationId: 'conv-1', updatedAt: '2026-12-23T09:00:00.000Z' }));
    store.saveRun(makeRun({ id: 'run-new', conversationId: 'conv-1', updatedAt: '2026-12-23T11:00:00.000Z' }));
    store.saveRun(makeRun({ id: 'run-other', conversationId: 'conv-2', updatedAt: '2026-12-23T12:00:00.000Z' }));

    expect(store.listRuns('conv-1').map((r) => r.id)).toEqual(['run-new', 'run-old']);
    expect(store.listRuns().map((r) => r.id)).toEqual(['run-other', 'run-new', 'run-old']);
    expect(store.listRuns(undefined, 2).map((r) => r.id)).toEqual(['run-other', 'run-new']);
  });
});
