import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectRunDiff, detectGitBranch, parseUnifiedGitDiff } from '../src/server/git-diff.js';
import type { Run } from '../src/shared/types.js';

describe('git-diff helpers', () => {
  const dirs: string[] = [];

  function makeDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-gitdiff-'));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('detects git branch inside a repo and returns undefined outside git', () => {
    const dir = makeDir();
    expect(detectGitBranch(dir)).toBeUndefined();

    execFileSync('git', ['init', '-b', 'feat/orca-pods'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'one\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

    expect(detectGitBranch(dir)).toBe('feat/orca-pods');
  });

  it('collects live git diffs for modified and untracked files', () => {
    const dir = makeDir();
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const x = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

    // Modify tracked file and create an untracked file
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const x = 2;\nexport const y = 3;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'new.ts'), 'export const fresh = true;\n', 'utf8');

    const run: Run = {
      id: 'run-diff-1',
      executor: 'codex',
      title: 'Test diff',
      cwd: dir,
      sandbox: 'workspace-write',
      status: 'idle',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastSeq: 0,
      turns: [],
    };

    const res = collectRunDiff(run);
    expect(res.gitBranch).toBe('main');
    const aEntry = res.files.find((f) => f.displayPath === 'a.ts');
    expect(aEntry).toBeDefined();
    expect(aEntry!.action).toBe('modified');
    expect(aEntry!.additions).toBe(2);
    expect(aEntry!.deletions).toBe(1);
    expect(aEntry!.diff).toContain('+export const y = 3;');

    const newEntry = res.files.find((f) => f.displayPath === 'new.ts');
    expect(newEntry).toBeDefined();
    expect(newEntry!.action).toBe('created');
    expect(newEntry!.diff).toContain('+export const fresh = true;');
  });

  it('falls back to trace unified diffs when cwd is not a git repo', () => {
    const dir = makeDir();
    const run: Run = {
      id: 'run-diff-2',
      executor: 'codex',
      title: 'Trace fallback',
      cwd: dir,
      sandbox: 'workspace-write',
      status: 'idle',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastSeq: 1,
      turns: [
        {
          id: 'turn-1',
          index: 1,
          sender: 'cat',
          prompt: 'edit',
          status: 'completed',
          createdAt: new Date().toISOString(),
          filesTouched: [
            {
              path: path.join(dir, 'notes.md'),
              displayPath: 'notes.md',
              action: 'modified',
              additions: 1,
              deletions: 0,
            },
          ],
          events: [
            {
              seq: 1,
              turnId: 'turn-1',
              ts: new Date().toISOString(),
              kind: 'file_change',
              summary: 'Changed notes.md',
              detail: '--- notes.md\n@@ -1,1 +1,2 @@\n hello\n+world\n',
            },
          ],
          seenByCat: true,
        },
      ],
    };

    const res = collectRunDiff(run);
    expect(res.gitBranch).toBeUndefined();
    expect(res.files).toHaveLength(1);
    expect(res.files[0]!.source).toBe('trace');
    expect(res.files[0]!.diff).toContain('+world');
  });

  it('parses multi-file unified git diff chunks cleanly', () => {
    const raw = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,2 @@',
      ' const a = 1;',
      '+const b = 2;',
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export {};',
    ].join('\n');

    const files = parseUnifiedGitDiff(raw, '/repo');
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ displayPath: 'src/a.ts', action: 'modified', additions: 1, deletions: 0 });
    expect(files[1]).toMatchObject({ displayPath: 'src/old.ts', action: 'deleted', additions: 0, deletions: 1 });
  });
});
