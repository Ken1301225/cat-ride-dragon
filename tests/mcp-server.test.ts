import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAdapter } from '../src/server/adapters/codex-adapter.js';
import { JobTracker } from '../src/server/job-tracker.js';
import { RunManager } from '../src/server/run-manager.js';
import { RunStore } from '../src/server/run-store.js';
import { createRiderServer, UI_RESOURCE_URI } from '../src/server/tools.js';

const MOCK_CODEX = path.resolve(import.meta.dirname, 'fixtures/mock-codex.mjs');

describe('Cat Ride Dragon MCP Server', () => {
  const dirs: string[] = [];

  async function setupClientServer() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-mcp-'));
    dirs.push(dataDir);
    const store = new RunStore(dataDir);
    store.loadAll();
    const jobTracker = new JobTracker(dataDir);
    jobTracker.loadAll();
    const adapter = new CodexAdapter({
      command: process.execPath,
      baseArgs: [MOCK_CODEX],
    });
    const runManager = new RunManager(store, adapter, undefined, jobTracker);
    const server = createRiderServer({
      runManager,
      loadAppHtml: () => '<!doctype html><html><body>Cat Ride Dragon Test UI</body></html>',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    return { client, server, runManager };
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('serves the UI resource with text/html;profile=mcp-app MIME type', async () => {
    const { client } = await setupClientServer();
    const res = await client.readResource({ uri: UI_RESOURCE_URI });

    expect(res.contents).toHaveLength(1);
    expect(res.contents[0]!.mimeType).toBe('text/html;profile=mcp-app');
    expect('text' in res.contents[0]! && res.contents[0]!.text).toContain('Cat Ride Dragon Test UI');
  });

  it('registers dragon_ride with a single aux_pane entrypoint and app-only tools with visibility app', async () => {
    const { client } = await setupClientServer();
    const list = await client.listTools();

    const byName = new Map(list.tools.map((t) => [t.name, t]));
    const ride = byName.get('dragon_ride');
    expect(ride).toBeDefined();
    const rideMeta = ride?._meta as Record<string, unknown>;
    expect((rideMeta?.ui as Record<string, unknown>)?.resourceUri).toBe(UI_RESOURCE_URI);
    const agyUi = rideMeta?.['com.google.antigravity/ui'] as { entrypoints?: Array<Record<string, unknown>> };
    expect(agyUi?.entrypoints).toEqual([
      { type: 'aux_pane', title: 'Cat Ride Dragon', hideFloatingComposer: true },
    ]);

    // Ensure no other tool duplicates aux_pane entrypoint
    const toolsWithEntrypoints = list.tools.filter((t) => {
      const m = t._meta as Record<string, unknown> | undefined;
      return Boolean(m?.['com.google.antigravity/ui']);
    });
    expect(toolsWithEntrypoints.map((t) => t.name)).toEqual(['dragon_ride']);

    for (const appTool of [
      'app_get_state',
      'app_poll_run',
      'app_send_dragon',
      'app_stop_run',
      'app_get_diff',
      'app_create_run',
      'app_track_job',
      'app_remove_job',
    ]) {
      const tool = byName.get(appTool);
      expect(tool).toBeDefined();
      const vis = ((tool?._meta as Record<string, unknown>)?.ui as Record<string, unknown>)?.visibility;
      expect(vis).toEqual(['app']);
    }
  });

  it('supports Orca-style dispatch_parallel, app_create_run, and app_get_diff', async () => {
    const { client } = await setupClientServer();

    const parallel = await client.callTool({
      name: 'dragon_ride',
      arguments: {
        action: 'dispatch_parallel',
        cwd: os.tmpdir(),
        conversationId: 'conv-par',
        worktree: false,
        tasks: [
          { title: 'Pod Alpha', prompt: 'fast-task alpha' },
          { title: 'Pod Beta', prompt: 'fast-task beta' },
        ],
      },
    });
    expect(parallel.isError).toBeFalsy();
    const parData = parallel.structuredContent as { runs: Array<{ id: string; podGroup?: string }> };
    expect(parData.runs).toHaveLength(2);
    expect(parData.runs[0]!.podGroup).toBeDefined();
    expect(parData.runs[0]!.podGroup).toBe(parData.runs[1]!.podGroup);

    await Promise.all(
      parData.runs.map((r) => client.callTool({ name: 'dragon_wait', arguments: { runId: r.id, timeoutSeconds: 10 } })),
    );

    const diffRes = await client.callTool({
      name: 'app_get_diff',
      arguments: { runId: parData.runs[0]!.id },
    });
    expect(diffRes.isError).toBeFalsy();
    const diffData = diffRes.structuredContent as { runId: string; files: unknown[] };
    expect(diffData.runId).toBe(parData.runs[0]!.id);
    expect(Array.isArray(diffData.files)).toBe(true);

    const created = await client.callTool({
      name: 'app_create_run',
      arguments: {
        title: 'User spawned pod',
        prompt: 'fast-task manual',
        cwd: os.tmpdir(),
        sandbox: 'workspace-write',
        worktree: false,
      },
    });
    expect(created.isError).toBeFalsy();
    const createdState = created.structuredContent as { activeRun?: { id: string; title: string } };
    expect(createdState.activeRun?.title).toBe('User spawned pod');
    await client.callTool({
      name: 'dragon_wait',
      arguments: { runId: createdState.activeRun!.id, timeoutSeconds: 10 },
    });
  });

  it('tracks training/download progress jobs via dragon_ride(track_job) and dragon_progress', async () => {
    const { client } = await setupClientServer();

    const started = await client.callTool({
      name: 'dragon_ride',
      arguments: {
        action: 'track_job',
        title: 'Train RL Policy',
        jobKind: 'training',
        total: 1000,
        unit: 'step',
        conversationId: 'conv-job',
      },
    });
    expect(started.isError).toBeFalsy();
    const state1 = started.structuredContent as { jobs: Array<{ id: string; title: string }> };
    expect(state1.jobs).toHaveLength(1);
    const jobId = state1.jobs[0]!.id;

    const upd = await client.callTool({
      name: 'dragon_progress',
      arguments: {
        jobId,
        current: 400,
        total: 1000,
        rateText: '12.5 it/s',
        etaSeconds: 48,
        metrics: { loss: '0.214' },
      },
    });
    expect(upd.isError).toBeFalsy();
    const updJob = (upd.structuredContent as { job: { progress: { percent: number; etaSeconds: number } } }).job;
    expect(updJob.progress.percent).toBe(40);
    expect(updJob.progress.etaSeconds).toBe(48);

    const removed = await client.callTool({
      name: 'app_remove_job',
      arguments: { jobId, conversationId: 'conv-job' },
    });
    expect(removed.isError).toBeFalsy();
    expect((removed.structuredContent as { jobs: unknown[] }).jobs).toHaveLength(0);
  });

  it('supports opening with {}, dispatching, waiting, and sending Tell Dragon turns', async () => {
    const { client } = await setupClientServer();

    const opened = await client.callTool({ name: 'dragon_ride', arguments: {} });
    expect(opened.isError).toBeFalsy();

    const dispatched = await client.callTool({
      name: 'dragon_ride',
      arguments: {
        action: 'dispatch',
        title: 'Demo task',
        prompt: 'fast-task',
        cwd: os.tmpdir(),
        conversationId: 'conv-abc',
      },
    });
    const dispatchData = dispatched.structuredContent as { activeRun?: { id: string } };
    const runId = dispatchData.activeRun!.id;
    expect(runId).toMatch(/^run-/);

    const waited = await client.callTool({
      name: 'dragon_wait',
      arguments: { runId, timeoutSeconds: 10 },
    });
    const digest = waited.structuredContent as { runStatus: string; activeTurn?: { finalReply?: string } };
    expect(digest.runStatus).toBe('idle');
    expect(digest.activeTurn?.finalReply).toContain('Completed fast-task');

    const userSend = await client.callTool({
      name: 'app_send_dragon',
      arguments: { runId, prompt: 'fast-task from user', mode: 'queue' },
    });
    expect(userSend.isError).toBeFalsy();

    const waited2 = await client.callTool({
      name: 'dragon_wait',
      arguments: { runId, timeoutSeconds: 10 },
    });
    const digest2 = waited2.structuredContent as {
      userInterventions: Array<{ prompt: string }>;
    };
    expect(digest2.userInterventions).toHaveLength(1);
    expect(digest2.userInterventions[0]!.prompt).toBe('fast-task from user');
  });
});
