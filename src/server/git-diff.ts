import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DiffFileEntry, FileTouch, Run, RunDiffResponse } from '../shared/types.js';

const MAX_DIFF_BYTES = 64 * 1024;
const GIT_HEAD_PATH_TTL_MS = 10_000;

const cwdToHeadPathCache = new Map<string, { headPath: string | null; expiresAt: number }>();
const headContentCache = new Map<string, { mtimeMs: number; branch?: string }>();

function runGit(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 4 * 1024 * 1024,
      timeout: 5000,
    });
  } catch {
    return null;
  }
}

function resolveGitHeadPath(resolvedCwd: string): string | null {
  const now = Date.now();
  const cached = cwdToHeadPathCache.get(resolvedCwd);
  if (cached && cached.expiresAt > now) {
    if (cached.headPath || !fs.existsSync(path.join(resolvedCwd, '.git'))) {
      return cached.headPath;
    }
  }

  let current = resolvedCwd;
  let found: string | null = null;
  // Pure filesystem lookup (zero git subprocess spawn) supporting standard repos and git worktrees.
  for (let depth = 0; depth < 32; depth++) {
    const dotGit = path.join(current, '.git');
    try {
      const stat = fs.statSync(dotGit);
      let headPath: string | null = null;
      if (stat.isDirectory()) {
        headPath = path.join(dotGit, 'HEAD');
      } else if (stat.isFile()) {
        const ptr = fs.readFileSync(dotGit, 'utf8').trim();
        const m = ptr.match(/^gitdir:\s*(.+)$/i);
        if (m?.[1]) {
          const gitDir = path.isAbsolute(m[1]) ? m[1] : path.resolve(current, m[1]);
          headPath = path.join(gitDir, 'HEAD');
        }
      }
      if (headPath && fs.existsSync(headPath)) {
        found = headPath;
      }
      break;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  if (cwdToHeadPathCache.size > 256) {
    cwdToHeadPathCache.clear();
  }
  cwdToHeadPathCache.set(resolvedCwd, { headPath: found, expiresAt: now + GIT_HEAD_PATH_TTL_MS });
  return found;
}

export function detectGitBranch(cwd: string): string | undefined {
  if (!cwd) return undefined;
  let resolved: string;
  try {
    resolved = path.resolve(cwd);
  } catch {
    return undefined;
  }

  const headPath = resolveGitHeadPath(resolved);
  if (!headPath) return undefined;

  try {
    const stat = fs.statSync(headPath);
    const cached = headContentCache.get(headPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.branch;
    }
    const head = fs.readFileSync(headPath, 'utf8').trim();
    let branch: string | undefined;
    if (head.startsWith('ref:')) {
      const ref = head.slice(4).trim();
      branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    } else {
      branch = head ? head.slice(0, 8) : undefined;
    }
    if (headContentCache.size > 256) {
      headContentCache.clear();
    }
    headContentCache.set(headPath, { mtimeMs: stat.mtimeMs, branch });
    return branch;
  } catch {
    cwdToHeadPathCache.delete(resolved);
    return undefined;
  }
}

function clampDiff(text: string): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= MAX_DIFF_BYTES) return text;
  return `${buf.subarray(0, MAX_DIFF_BYTES).toString('utf8')}\n... [diff truncated]`;
}

function countAdditionsDeletions(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

export function parseUnifiedGitDiff(rawDiff: string, cwd: string): DiffFileEntry[] {
  if (!rawDiff.trim()) return [];

  const sections = rawDiff.split(/^diff --git /m).filter((s) => s.trim().length > 0);
  const entries: DiffFileEntry[] = [];

  for (const sec of sections) {
    const fullChunk = `diff --git ${sec}`.trimEnd();
    const firstLine = sec.split(/\r?\n/, 1)[0] ?? '';
    const match = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
    const relPath = match?.[2] ?? match?.[1] ?? 'unknown';

    let action: FileTouch['action'] = 'modified';
    if (/^new file mode /m.test(sec) || /^--- \/dev\/null$/m.test(sec)) {
      action = 'created';
    } else if (/^deleted file mode /m.test(sec) || /^\+\+\+ \/dev\/null$/m.test(sec)) {
      action = 'deleted';
    }

    const { additions, deletions } = countAdditionsDeletions(fullChunk);
    entries.push({
      path: path.resolve(cwd, relPath),
      displayPath: relPath,
      action,
      additions,
      deletions,
      diff: clampDiff(fullChunk),
      source: 'git',
    });
  }

  return entries;
}

function buildUntrackedEntry(cwd: string, relPath: string): DiffFileEntry | null {
  const absPath = path.resolve(cwd, relPath);
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 256 * 1024) {
      return {
        path: absPath,
        displayPath: relPath,
        action: 'created',
        additions: 0,
        deletions: 0,
        diff: `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,1 @@\n+[Binary or large file: ${stat.size} bytes]`,
        source: 'git',
      };
    }
    const content = fs.readFileSync(absPath, 'utf8');
    if (content.includes('\0')) {
      return {
        path: absPath,
        displayPath: relPath,
        action: 'created',
        additions: 0,
        deletions: 0,
        diff: `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,1 @@\n+[Binary file]`,
        source: 'git',
      };
    }
    const lines = content.split(/\r?\n/);
    if (lines[lines.length - 1] === '') lines.pop();
    const body = lines.map((l) => `+${l}`).join('\n');
    const diff = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
    return {
      path: absPath,
      displayPath: relPath,
      action: 'created',
      additions: lines.length,
      deletions: 0,
      diff: clampDiff(diff),
      source: 'git',
    };
  } catch {
    return null;
  }
}

function collectTraceDiffs(run: Run): DiffFileEntry[] {
  const byPath = new Map<string, DiffFileEntry>();

  for (const turn of run.turns) {
    for (const file of turn.filesTouched) {
      const existing = byPath.get(file.path);
      if (!existing) {
        byPath.set(file.path, {
          path: file.path,
          displayPath: file.displayPath,
          action: file.action,
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
          diff: '',
          source: 'trace',
        });
      } else {
        if (file.additions !== undefined) existing.additions = file.additions;
        if (file.deletions !== undefined) existing.deletions = file.deletions;
      }
    }

    for (const evt of turn.events) {
      if (evt.kind !== 'file_change' || !evt.detail) continue;
      // Split trace diff by `--- <displayPath>` headers if multiple files share one event
      const chunks = evt.detail.split(/(?=^--- )/m).filter((c) => c.trim().length > 0);
      for (const chunk of chunks) {
        const headerMatch = chunk.match(/^--- (.+)$/m);
        const targetDisplay = headerMatch?.[1]?.trim();
        let matched: DiffFileEntry | undefined;
        if (targetDisplay) {
          for (const entry of byPath.values()) {
            if (entry.displayPath === targetDisplay || entry.path === targetDisplay) {
              matched = entry;
              break;
            }
          }
        }
        if (matched) {
          matched.diff = clampDiff(matched.diff ? `${matched.diff}\n${chunk.trim()}` : chunk.trim());
          const stats = countAdditionsDeletions(matched.diff);
          if (matched.additions === 0 && matched.deletions === 0) {
            matched.additions = stats.additions;
            matched.deletions = stats.deletions;
          }
        }
      }
    }
  }

  return Array.from(byPath.values());
}

export function collectRunDiff(run: Run): RunDiffResponse {
  const gitBranch = detectGitBranch(run.cwd);
  if (gitBranch) {
    // Compare working tree + index against HEAD (fallback to plain `git diff` if repo has no commits yet)
    const rawDiff =
      runGit(run.cwd, ['diff', 'HEAD', '--no-color']) ??
      runGit(run.cwd, ['diff', '--no-color']) ??
      '';
    const files = parseUnifiedGitDiff(rawDiff, run.cwd);
    const seen = new Set(files.map((f) => f.displayPath));

    const untrackedRaw = runGit(run.cwd, ['ls-files', '--others', '--exclude-standard']);
    if (untrackedRaw) {
      for (const rel of untrackedRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 40)) {
        if (seen.has(rel)) continue;
        const entry = buildUntrackedEntry(run.cwd, rel);
        if (entry) files.push(entry);
      }
    }

    if (files.length > 0) {
      return { runId: run.id, cwd: run.cwd, gitBranch, files };
    }
  }

  return {
    runId: run.id,
    cwd: run.cwd,
    gitBranch,
    files: collectTraceDiffs(run),
  };
}
