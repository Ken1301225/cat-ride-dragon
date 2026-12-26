export type ExecutorKind = 'codex';
export type RunSource = 'managed' | 'external';
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type RunStatus = 'running' | 'idle' | 'error' | 'stopped';
export type TurnSender = 'cat' | 'user' | 'external';
export type TurnStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
export type QueueMode = 'queue' | 'interrupt';
export type JobKind = 'training' | 'download' | 'build' | 'generic';
export type JobStatus = 'running' | 'completed' | 'failed' | 'stopped';

export interface ProgressSnapshot {
  percent?: number;
  current?: number;
  total?: number;
  unit?: string;
  label?: string;
  stage?: string;
  rateText?: string;
  elapsedSeconds?: number;
  etaSeconds?: number;
  metrics?: Record<string, string>;
  sourceLine?: string;
  updatedAt: string;
}

export interface TrackedJob {
  id: string;
  runId?: string;
  conversationId?: string;
  title: string;
  kind: JobKind;
  status: JobStatus;
  logPath?: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  errorMessage?: string;
  progress: ProgressSnapshot;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
}

export interface FileTouch {
  path: string;
  displayPath: string;
  action: 'created' | 'modified' | 'deleted' | 'unknown';
  additions?: number;
  deletions?: number;
}

export type TraceEventKind =
  | 'status'
  | 'reasoning'
  | 'command'
  | 'file_change'
  | 'agent_message'
  | 'usage'
  | 'error'
  | 'raw';

export interface TraceEvent {
  seq: number;
  turnId: string;
  ts: string;
  kind: TraceEventKind;
  itemId?: string;
  status?: 'in_progress' | 'completed' | 'failed';
  summary: string;
  detail?: string;
  /** True when a large detail payload was omitted for fast initial transfer and can be fetched lazily. */
  hasDetail?: boolean;
  command?: string;
  exitCode?: number;
  files?: FileTouch[];
}

export interface Turn {
  id: string;
  index: number;
  sender: TurnSender;
  prompt: string;
  status: TurnStatus;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  finalReply?: string;
  errorMessage?: string;
  filesTouched: FileTouch[];
  tokenUsage?: TokenUsage;
  liveProgress?: ProgressSnapshot;
  events: TraceEvent[];
  seenByCat: boolean;
}

export interface Run {
  id: string;
  conversationId?: string;
  source?: RunSource;
  rolloutPath?: string;
  podGroup?: string;
  gitBranch?: string;
  executor: ExecutorKind;
  title: string;
  cwd: string;
  sandbox: SandboxMode;
  model?: string;
  worktree?: boolean;
  sessionId?: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  totalTurnCount?: number;
  turns: Turn[];
}

export interface RunSummary {
  id: string;
  conversationId?: string;
  source?: RunSource;
  podGroup?: string;
  gitBranch?: string;
  executor: ExecutorKind;
  title: string;
  cwd: string;
  sandbox: SandboxMode;
  model?: string;
  worktree?: boolean;
  sessionId?: string;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  filesTouchedCount: number;
  lastSeq: number;
  activeTurnStatus?: TurnStatus;
  activeTurnStartedAt?: string;
}

export interface TurnHeader {
  id: string;
  index: number;
  sender: TurnSender;
  prompt: string;
  status: TurnStatus;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  finalReply?: string;
  errorMessage?: string;
  filesTouched: FileTouch[];
  tokenUsage?: TokenUsage;
  liveProgress?: ProgressSnapshot;
  seenByCat: boolean;
}

export interface AppStateSnapshot {
  runs: RunSummary[];
  activeRun: Run | null;
  jobs: TrackedJob[];
  conversationId?: string;
  stateSignature?: string;
}

export interface PollResponse {
  unchanged?: boolean;
  stateSignature?: string;
  run?: Omit<Run, 'turns'> & { turns: TurnHeader[] };
  newEvents: TraceEvent[];
  lastSeq: number;
  runs?: RunSummary[];
  jobs?: TrackedJob[];
}

export interface UserInterventionDigest {
  turnId: string;
  index: number;
  prompt: string;
  status: TurnStatus;
  finalReply?: string;
  errorMessage?: string;
  filesTouched: FileTouch[];
}

export interface WaitDigest {
  runId: string;
  title: string;
  runStatus: RunStatus;
  sessionId?: string;
  timedOut: boolean;
  activeTurn: {
    id: string;
    index: number;
    sender: TurnSender;
    status: TurnStatus;
    elapsedMs: number;
    currentPhase: string;
    recentCommands: Array<{ command: string; status?: string; exitCode?: number }>;
    filesTouched: FileTouch[];
    finalReply?: string;
    errorMessage?: string;
  } | null;
  queuedCount: number;
  userInterventions: UserInterventionDigest[];
  guidanceHint: string;
}

export interface TurnInspectResult {
  runId: string;
  turn: TurnHeader;
  events: TraceEvent[];
}

export interface DiffFileEntry {
  path: string;
  displayPath: string;
  action: FileTouch['action'];
  additions: number;
  deletions: number;
  diff: string;
  source: 'git' | 'trace';
}

export interface RunDiffResponse {
  runId: string;
  cwd: string;
  gitBranch?: string;
  files: DiffFileEntry[];
}
