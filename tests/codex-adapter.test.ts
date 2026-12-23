import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAdapter, buildCodexArgs, isInsideGitRepo } from '../src/server/adapters/codex-adapter.js';
import type { ParsedCodexSignal } from '../src/server/adapters/codex-parser.js';

const MOCK_CODEX = path.resolve(import.meta.dirname, 'fixtures/mock-codex.mjs');

describe('CodexAdapter argument building', () => {
  it('builds initial codex exec args with approval_policy never and stdin prompt', () => {
    const args = buildCodexArgs({
      cwd: '/repo',
      sandbox: 'workspace-write',
      model: 'gpt-5-codex',
      worktree: true,
      skipGitRepoCheck: true,
    });

    expect(args).toEqual([
      'exec',
      '--json',
      '-C',
      '/repo',
      '-s',
      'workspace-write',
      '-c',
      'approval_policy="never"',
      '--skip-git-repo-check',
      '-m',
      'gpt-5-codex',
      '--worktree',
      '-',
    ]);
  });

  it('builds resume args when sessionId is provided', () => {
    const args = buildCodexArgs({
      cwd: '/repo',
      sandbox: 'workspace-write',
      sessionId: '01a2a2e4-980b-7022-87e5-02ae4248b3fa',
      skipGitRepoCheck: false,
    });

    expect(args).toEqual([
      'exec',
      'resume',
      '--json',
      '-c',
      'approval_policy="never"',
      '01a2a2e4-980b-7022-87e5-02ae4248b3fa',
      '-',
    ]);
  });
});

describe('isInsideGitRepo', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('detects git repo in parent directories and returns false outside git', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-git-check-'));
    dirs.push(base);
    const nested = path.join(base, 'a', 'b');
    fs.mkdirSync(nested, { recursive: true });

    expect(isInsideGitRepo(nested)).toBe(false);

    fs.mkdirSync(path.join(base, '.git'));
    expect(isInsideGitRepo(nested)).toBe(true);
  });
});

describe('CodexAdapter spawnTurn', () => {
  it('streams JSONL signals from a mock codex binary and resolves on exit', async () => {
    const adapter = new CodexAdapter({
      command: process.execPath,
      baseArgs: [MOCK_CODEX],
    });

    const signals: ParsedCodexSignal[] = [];
    const stderrChunks: string[] = [];

    const proc = adapter.spawnTurn({
      cwd: os.tmpdir(),
      sandbox: 'workspace-write',
      prompt: 'fast-task',
      onSignal: (s) => signals.push(s),
      onStderr: (chunk) => stderrChunks.push(chunk),
    });

    const exit = await proc.exited;
    expect(exit.code).toBe(0);
    expect(signals.some((s) => s.sessionId === 'mock-session-001')).toBe(true);
    expect(signals.some((s) => s.finalReply?.includes('Completed fast-task'))).toBe(true);
    expect(stderrChunks.join('')).toContain('mock-codex');
  });

  it('stops a slow running turn cleanly via stop()', async () => {
    const adapter = new CodexAdapter({
      command: process.execPath,
      baseArgs: [MOCK_CODEX],
    });

    const proc = adapter.spawnTurn({
      cwd: os.tmpdir(),
      sandbox: 'workspace-write',
      prompt: 'slow-task',
      onSignal: () => {},
      onStderr: () => {},
    });

    await new Promise((r) => setTimeout(r, 80));
    proc.stop();
    const exit = await proc.exited;
    expect(exit.signal === 'SIGTERM' || exit.signal === 'SIGKILL' || exit.code !== 0).toBe(true);
  });
});
