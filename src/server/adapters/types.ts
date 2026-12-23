import type { ExecutorKind, SandboxMode } from '../../shared/types.js';
import type { ParsedCodexSignal } from './codex-parser.js';

export interface SpawnTurnOptions {
  cwd: string;
  sandbox: SandboxMode;
  prompt: string;
  model?: string;
  worktree?: boolean;
  sessionId?: string;
  onSignal: (signal: ParsedCodexSignal) => void;
  onStderr: (chunk: string) => void;
}

export interface ProcessExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  spawnError?: string;
}

export interface RunningProcessHandle {
  pid?: number;
  stop: () => void;
  exited: Promise<ProcessExitResult>;
}

export interface ExecutorAdapter {
  readonly kind: ExecutorKind;
  spawnTurn(options: SpawnTurnOptions): RunningProcessHandle;
}
