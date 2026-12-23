import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { SandboxMode } from '../../shared/types.js';
import { parseCodexLine } from './codex-parser.js';
import type { ExecutorAdapter, ProcessExitResult, RunningProcessHandle, SpawnTurnOptions } from './types.js';

export interface BuildCodexArgsOptions {
  cwd: string;
  sandbox: SandboxMode;
  model?: string;
  worktree?: boolean;
  sessionId?: string;
  skipGitRepoCheck: boolean;
}

export function isInsideGitRepo(dir: string): boolean {
  let current = path.resolve(dir);
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return true;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export function buildCodexArgs(options: BuildCodexArgsOptions): string[] {
  const args: string[] = ['exec'];
  const isResume = Boolean(options.sessionId);

  if (isResume) {
    args.push('resume', '--json', '-c', 'approval_policy="never"');
    if (options.skipGitRepoCheck) {
      args.push('--skip-git-repo-check');
    }
    if (options.model) {
      args.push('-m', options.model);
    }
    args.push(options.sessionId!, '-');
    return args;
  }

  args.push('--json', '-C', options.cwd, '-s', options.sandbox, '-c', 'approval_policy="never"');
  if (options.skipGitRepoCheck) {
    args.push('--skip-git-repo-check');
  }
  if (options.model) {
    args.push('-m', options.model);
  }
  if (options.worktree) {
    args.push('--worktree');
  }
  args.push('-');
  return args;
}

export interface CodexAdapterConfig {
  command?: string;
  baseArgs?: string[];
  killGraceMs?: number;
}

export class CodexAdapter implements ExecutorAdapter {
  readonly kind = 'codex' as const;
  private readonly command: string;
  private readonly baseArgs: string[];
  private readonly killGraceMs: number;

  constructor(config: CodexAdapterConfig = {}) {
    this.command = config.command ?? (process.platform === 'win32' ? 'codex.cmd' : 'codex');
    this.baseArgs = config.baseArgs ?? [];
    this.killGraceMs = config.killGraceMs ?? 5000;
  }

  spawnTurn(options: SpawnTurnOptions): RunningProcessHandle {
    const skipGitRepoCheck = !isInsideGitRepo(options.cwd);
    const codexArgs = buildCodexArgs({
      cwd: options.cwd,
      sandbox: options.sandbox,
      model: options.model,
      worktree: options.worktree,
      sessionId: options.sessionId,
      skipGitRepoCheck,
    });

    const child = spawn(this.command, [...this.baseArgs, ...codexArgs], {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });

    let killTimer: NodeJS.Timeout | undefined;
    let settled = false;

    const exited = new Promise<ProcessExitResult>((resolve) => {
      const finish = (result: ProcessExitResult) => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        resolve(result);
      };

      child.on('error', (err) => {
        finish({ code: null, signal: null, spawnError: err.message });
      });

      child.on('close', (code, signal) => {
        finish({ code, signal });
      });
    });

    if (child.stdout) {
      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', (line) => {
        const signal = parseCodexLine(line, options.cwd);
        if (
          signal.sessionId ||
          signal.event ||
          signal.finalReply !== undefined ||
          signal.tokenUsage ||
          signal.turnFailedMessage
        ) {
          options.onSignal(signal);
        }
      });
    }

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        options.onStderr(chunk);
      });
    }

    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE if process exits early.
      });
      child.stdin.end(`${options.prompt}\n`, 'utf8');
    }

    const stop = () => {
      if (settled) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // Process already exited.
      }
      killTimer = setTimeout(() => {
        if (!settled) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already exited.
          }
        }
      }, this.killGraceMs);
      killTimer.unref?.();
    };

    return {
      pid: child.pid,
      stop,
      exited,
    };
  }
}
