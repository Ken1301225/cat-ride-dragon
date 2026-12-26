import crypto from 'node:crypto';
import type {
  AppStateSnapshot,
  FileTouch,
  PollResponse,
  QueueMode,
  Run,
  RunDiffResponse,
  RunSummary,
  SandboxMode,
  TraceEvent,
  TrackedJob,
  Turn,
  TurnHeader,
  TurnInspectResult,
  TurnSender,
  UserInterventionDigest,
  WaitDigest,
} from '../shared/types.js';
import type { ParsedCodexSignal, TraceEventPayload } from './adapters/codex-parser.js';
import type { CodexSessionScanner } from './adapters/codex-session-scanner.js';
import type { ExecutorAdapter, RunningProcessHandle } from './adapters/types.js';
import { collectRunDiff, detectGitBranch } from './git-diff.js';
import type { JobTracker, StartJobParams, UpdateJobParams } from './job-tracker.js';
import { parseProgressFromText } from './progress-parser.js';
import type { RunStore } from './run-store.js';

export interface DispatchParams {
  title: string;
  prompt: string;
  cwd: string;
  conversationId?: string;
  podGroup?: string;
  sandbox?: SandboxMode;
  model?: string;
  worktree?: boolean;
}

export interface ParallelTaskSpec {
  title: string;
  prompt: string;
  model?: string;
  sandbox?: SandboxMode;
}

export interface DispatchParallelParams {
  tasks: ParallelTaskSpec[];
  cwd: string;
  conversationId?: string;
  sandbox?: SandboxMode;
  model?: string;
  worktree?: boolean;
}

export interface ReplyParams {
  runId: string;
  sender: TurnSender;
  prompt: string;
  mode?: QueueMode;
}

interface ActiveSlot {
  turnId: string;
  handle: RunningProcessHandle;
  interrupted: boolean;
  stderrChunks: string[];
  turnFailedMessage?: string;
}

function makeRunId(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex');
  return `run-${date}-${rand}`;
}

function toTurnHeader(turn: Turn): TurnHeader {
  return {
    id: turn.id,
    index: turn.index,
    sender: turn.sender,
    prompt: turn.prompt,
    status: turn.status,
    createdAt: turn.createdAt,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    finalReply: turn.finalReply,
    errorMessage: turn.errorMessage,
    filesTouched: turn.filesTouched,
    tokenUsage: turn.tokenUsage,
    liveProgress: turn.liveProgress,
    seenByCat: turn.seenByCat,
  };
}

function countUniqueFiles(run: Run): number {
  const paths = new Set<string>();
  for (const turn of run.turns) {
    for (const f of turn.filesTouched) {
      paths.add(f.path);
    }
  }
  return paths.size;
}

function toRunSummary(run: Run): RunSummary {
  const active = run.turns.find((t) => t.status === 'running') ?? run.turns[run.turns.length - 1];
  return {
    id: run.id,
    conversationId: run.conversationId,
    source: run.source ?? 'managed',
    podGroup: run.podGroup,
    gitBranch: run.gitBranch,
    executor: run.executor,
    title: run.title,
    cwd: run.cwd,
    sandbox: run.sandbox,
    model: run.model,
    worktree: run.worktree,
    sessionId: run.sessionId,
    status: run.status,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    turnCount: run.turns.length,
    filesTouchedCount: countUniqueFiles(run),
    lastSeq: run.lastSeq,
    activeTurnStatus: active?.status,
    activeTurnStartedAt: active?.startedAt,
  };
}

function mergeFiles(target: FileTouch[], incoming: FileTouch[]): void {
  for (const item of incoming) {
    const existing = target.find((f) => f.path === item.path);
    if (existing) {
      existing.action = item.action !== 'unknown' ? item.action : existing.action;
      if (item.additions !== undefined) existing.additions = item.additions;
      if (item.deletions !== undefined) existing.deletions = item.deletions;
    } else {
      target.push({ ...item });
    }
  }
}

const INLINE_DETAIL_LIMIT = 1200;
const INLINE_REASONING_LIMIT = 2000;

function isDuplicateFinalAgentMessage(evt: TraceEvent, turnFinalReply?: string): boolean {
  return Boolean(
    evt.kind === 'agent_message' &&
      evt.detail &&
      turnFinalReply &&
      evt.detail.trim() === turnFinalReply.trim(),
  );
}

function slimEvent(evt: TraceEvent): TraceEvent {
  if (
    (evt.kind === 'command' || evt.kind === 'file_change' || evt.kind === 'raw') &&
    evt.detail &&
    evt.detail.length > INLINE_DETAIL_LIMIT
  ) {
    return {
      ...evt,
      detail: undefined,
      hasDetail: true,
    };
  }
  if (evt.kind === 'reasoning' && evt.detail && evt.detail.length > INLINE_REASONING_LIMIT) {
    return {
      ...evt,
      detail: undefined,
      hasDetail: true,
    };
  }
  return evt;
}

function buildStateSignature(
  run: Run | null,
  summaries: RunSummary[],
  jobs: TrackedJob[],
): string {
  const runPart = run ? `${run.id}:${run.status}:${run.lastSeq}:${run.updatedAt}:${run.turns.length}` : 'none';
  const sumPart = summaries
    .map((s) => `${s.id}:${s.status}:${s.updatedAt}:${s.turnCount}`)
    .join(',');
  const jobPart = jobs
    .map((j) => `${j.id}:${j.status}:${j.updatedAt}:${j.progress.percent ?? ''}`)
    .join(',');
  return crypto
    .createHash('sha1')
    .update(`${runPart}|${sumPart}|${jobPart}`)
    .digest('hex')
    .slice(0, 12);
}

export class RunManager {
  private readonly activeSlots = new Map<string, ActiveSlot>();
  private readonly idleWaiters = new Map<string, Set<() => void>>();
  private cachedExternalSummaries: RunSummary[] = [];
  private lastSummaryScanMs = 0;
  private readonly summaryCacheTtlMs = 3000;

  constructor(
    private readonly store: RunStore,
    private readonly adapter: ExecutorAdapter,
    private readonly scanner?: CodexSessionScanner,
    private readonly jobTracker?: JobTracker,
  ) {}

  startJob(params: StartJobParams): TrackedJob {
    if (!this.jobTracker) throw new Error('Job tracking is not configured.');
    return this.jobTracker.startJob(params);
  }

  updateJob(params: UpdateJobParams): TrackedJob {
    if (!this.jobTracker) throw new Error('Job tracking is not configured.');
    return this.jobTracker.updateJob(params);
  }

  finishJob(jobId: string, status: 'completed' | 'failed' | 'stopped', errorMessage?: string): TrackedJob {
    if (!this.jobTracker) throw new Error('Job tracking is not configured.');
    return this.jobTracker.finishJob(jobId, status, errorMessage);
  }

  removeJob(jobId: string): boolean {
    if (!this.jobTracker) return false;
    return this.jobTracker.removeJob(jobId);
  }

  listJobs(conversationId?: string): TrackedJob[] {
    return this.jobTracker ? this.jobTracker.listJobs(conversationId) : [];
  }

  dispatch(params: DispatchParams): Run {
    const now = new Date().toISOString();
    const run: Run = {
      id: makeRunId(),
      conversationId: params.conversationId,
      source: 'managed',
      podGroup: params.podGroup,
      gitBranch: detectGitBranch(params.cwd),
      executor: this.adapter.kind,
      title: params.title.trim() || 'Codex task',
      cwd: params.cwd,
      sandbox: params.sandbox ?? 'workspace-write',
      model: params.model,
      worktree: params.worktree,
      status: 'running',
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
      turns: [
        {
          id: 'turn-1',
          index: 1,
          sender: 'cat',
          prompt: params.prompt,
          status: 'queued',
          createdAt: now,
          filesTouched: [],
          events: [],
          seenByCat: true,
        },
      ],
    };

    this.store.saveRun(run);
    this.pumpQueue(run.id);
    return this.store.getRun(run.id)!;
  }

  dispatchParallel(params: DispatchParallelParams): Run[] {
    if (!params.tasks.length) {
      throw new Error('dispatch_parallel requires at least one task.');
    }
    const podGroup = `pod-${crypto.randomBytes(3).toString('hex')}`;
    const useWorktree = params.worktree ?? Boolean(detectGitBranch(params.cwd));
    return params.tasks.map((task) =>
      this.dispatch({
        title: task.title,
        prompt: task.prompt,
        cwd: params.cwd,
        conversationId: params.conversationId,
        podGroup,
        sandbox: task.sandbox ?? params.sandbox ?? 'workspace-write',
        model: task.model ?? params.model,
        worktree: useWorktree,
      }),
    );
  }

  getDiff(runId: string): RunDiffResponse {
    const run = this.requireRunAnywhere(runId);
    return collectRunDiff(run);
  }

  reply(params: ReplyParams): { run: Run; turn: Turn } {
    const run = this.requireOrAdoptRun(params.runId);
    const mode: QueueMode = params.mode ?? 'queue';
    const now = new Date().toISOString();
    const nextIndex = run.turns.length + 1;
    const turn: Turn = {
      id: `turn-${nextIndex}`,
      index: nextIndex,
      sender: params.sender,
      prompt: params.prompt,
      status: 'queued',
      createdAt: now,
      filesTouched: [],
      events: [],
      seenByCat: params.sender === 'cat',
    };

    const slot = this.activeSlots.get(run.id);
    if (slot && mode === 'interrupt') {
      // Place interrupt turn immediately ahead of any previously queued turns.
      const firstQueuedIdx = run.turns.findIndex((t) => t.status === 'queued');
      if (firstQueuedIdx >= 0) {
        run.turns.splice(firstQueuedIdx, 0, turn);
        run.turns.forEach((t, idx) => {
          t.index = idx + 1;
        });
      } else {
        run.turns.push(turn);
      }
      run.updatedAt = now;
      this.appendEvent(run, turn, {
        kind: 'status',
        status: 'in_progress',
        summary: `Interrupting current turn to run ${params.sender === 'user' ? 'user' : 'Cat'} instruction`,
      });
      slot.interrupted = true;
      slot.handle.stop();
      this.store.saveRun(run);
      return { run, turn };
    }

    run.turns.push(turn);
    run.updatedAt = now;
    if (slot) {
      this.appendEvent(run, turn, {
        kind: 'status',
        status: 'in_progress',
        summary: 'Queued — waiting for current turn to finish',
      });
      this.store.saveRun(run);
      return { run, turn };
    }

    this.store.saveRun(run);
    this.pumpQueue(run.id);
    return { run: this.store.getRun(run.id)!, turn };
  }

  stop(runId: string, clearQueue = true): Run {
    const run = this.requireRun(runId);
    const now = new Date().toISOString();

    if (clearQueue) {
      for (const turn of run.turns) {
        if (turn.status === 'queued') {
          turn.status = 'interrupted';
          turn.endedAt = now;
          this.appendEvent(run, turn, {
            kind: 'status',
            status: 'failed',
            summary: 'Cancelled from queue',
          });
        }
      }
    }

    const slot = this.activeSlots.get(runId);
    if (slot) {
      slot.interrupted = true;
      const activeTurn = run.turns.find((t) => t.id === slot.turnId);
      if (activeTurn) {
        this.appendEvent(run, activeTurn, {
          kind: 'status',
          status: 'failed',
          summary: 'Stop requested',
        });
      }
      slot.handle.stop();
    } else {
      run.status = 'stopped';
      run.updatedAt = now;
    }

    this.store.saveRun(run);
    return run;
  }

  async wait(runId: string, timeoutSeconds = 60): Promise<WaitDigest> {
    const run = this.requireRun(runId);
    const clampedMs = Math.max(50, Math.min(timeoutSeconds, 120) * 1000);

    let timedOut = false;
    if (this.hasPendingWork(run)) {
      timedOut = await new Promise<boolean>((resolve) => {
        const waiters = this.idleWaiters.get(runId) ?? new Set<() => void>();
        this.idleWaiters.set(runId, waiters);

        const onDone = () => {
          clearTimeout(timer);
          waiters.delete(onDone);
          resolve(false);
        };

        const timer = setTimeout(() => {
          waiters.delete(onDone);
          resolve(true);
        }, clampedMs);
        timer.unref?.();

        waiters.add(onDone);
      });
    }

    const fresh = this.requireRun(runId);
    return this.buildWaitDigest(fresh, timedOut);
  }

  getState(
    conversationId?: string,
    activeRunId?: string,
    options?: {
      forceScan?: boolean;
      compactForToolResult?: boolean;
      maxTurns?: number;
      slimDetails?: boolean;
    },
  ): AppStateSnapshot {
    const summaries = this.collectAllSummaries(conversationId, options?.forceScan ?? false);
    const jobs = this.listJobs(conversationId);

    let activeRun: Run | null = null;
    if (activeRunId) {
      activeRun = this.findRunAnywhere(activeRunId) ?? null;
    }
    if (!activeRun && summaries.length > 0) {
      activeRun = this.findRunAnywhere(summaries[0]!.id) ?? null;
    }

    const stateSignature = buildStateSignature(activeRun, summaries, jobs);

    if (activeRun) {
      const shouldSlim = options?.slimDetails ?? Boolean(options?.compactForToolResult);
      const maxTurns =
        options?.maxTurns !== undefined
          ? options.maxTurns
          : options?.compactForToolResult
            ? 12
            : 0;
      if (shouldSlim || maxTurns > 0) {
        activeRun = this.sliceAndSlimRun(activeRun, maxTurns, shouldSlim);
      }
    }

    return {
      runs: summaries,
      activeRun,
      jobs,
      conversationId,
      stateSignature,
    };
  }

  getEventDetail(runId: string, seq: number): { runId: string; seq: number; detail?: string } {
    const run = this.requireRunAnywhere(runId);
    for (const turn of run.turns) {
      for (const evt of turn.events) {
        if (evt.seq === seq) {
          return { runId: run.id, seq, detail: evt.detail };
        }
      }
    }
    return { runId: run.id, seq, detail: undefined };
  }

  pollRun(runId: string, afterSeq: number, knownSignature?: string): PollResponse {
    const run = this.requireRunAnywhere(runId);
    const summaries = this.collectAllSummaries(run.conversationId, false);
    const jobs = this.listJobs(run.conversationId);
    const stateSignature = buildStateSignature(run, summaries, jobs);

    if (knownSignature && knownSignature === stateSignature && run.lastSeq === afterSeq) {
      return {
        unchanged: true,
        stateSignature,
        newEvents: [],
        lastSeq: run.lastSeq,
      };
    }

    const newEvents: TraceEvent[] = [];
    for (const turn of run.turns) {
      for (const evt of turn.events) {
        if (evt.seq > afterSeq && !isDuplicateFinalAgentMessage(evt, turn.finalReply)) {
          newEvents.push(slimEvent(evt));
        }
      }
    }
    newEvents.sort((a, b) => a.seq - b.seq);

    const { turns, ...runMeta } = run;
    return {
      unchanged: false,
      stateSignature,
      run: {
        ...runMeta,
        totalTurnCount: turns.length,
        turns: turns.map(toTurnHeader),
      },
      newEvents,
      lastSeq: run.lastSeq,
      runs: summaries,
      jobs,
    };
  }

  listRuns(conversationId?: string, limit?: number): RunSummary[] {
    const all = this.collectAllSummaries(conversationId, true);
    if (typeof limit === 'number' && limit > 0) {
      return all.slice(0, limit);
    }
    return all;
  }

  inspectTurn(runId: string, turnId?: string, includeCommandOutput = true): TurnInspectResult {
    const run = this.requireRunAnywhere(runId);
    const turn = turnId
      ? run.turns.find((t) => t.id === turnId)
      : run.turns[run.turns.length - 1];
    if (!turn) {
      throw new Error(`Turn not found in run ${runId}`);
    }

    const events = includeCommandOutput
      ? turn.events
      : turn.events.map((e) => (e.kind === 'command' ? { ...e, detail: undefined } : e));

    return {
      runId: run.id,
      turn: toTurnHeader(turn),
      events,
    };
  }

  private sliceAndSlimRun(run: Run, maxTurns: number, slimDetails: boolean): Run {
    const totalTurnCount = run.turns.length;
    const sliced = maxTurns > 0 && totalTurnCount > maxTurns ? run.turns.slice(-maxTurns) : run.turns;
    const mapped = slimDetails
      ? sliced.map((turn) => ({
          ...turn,
          events: turn.events
            .filter((evt) => !isDuplicateFinalAgentMessage(evt, turn.finalReply))
            .map(slimEvent),
        }))
      : sliced;
    return {
      ...run,
      totalTurnCount,
      turns: mapped,
    };
  }

  private collectAllSummaries(conversationId?: string, forceScan = false): RunSummary[] {
    const managed = this.store.listRuns();
    const managedSessionIds = new Set<string>();
    for (const r of managed) {
      if (r.sessionId) managedSessionIds.add(r.sessionId);
    }

    let external: RunSummary[] = [];
    if (this.scanner) {
      const now = Date.now();
      if (forceScan || now - this.lastSummaryScanMs >= this.summaryCacheTtlMs) {
        this.cachedExternalSummaries = this.scanner.scanSummaries(managedSessionIds);
        this.lastSummaryScanMs = now;
      }
      external = this.cachedExternalSummaries.filter(
        (s) => !s.sessionId || !managedSessionIds.has(s.sessionId),
      );
    }

    const combined = [...managed.map(toRunSummary), ...external];

    combined.sort((a, b) => {
      const aRunning = a.status === 'running' ? 1 : 0;
      const bRunning = b.status === 'running' ? 1 : 0;
      if (aRunning !== bRunning) return bRunning - aRunning;

      if (conversationId) {
        const aMatch = a.conversationId === conversationId ? 1 : 0;
        const bMatch = b.conversationId === conversationId ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
      }

      return b.updatedAt.localeCompare(a.updatedAt);
    });

    return combined;
  }

  private findRunAnywhere(runId: string): Run | undefined {
    const managed = this.store.getRun(runId);
    if (managed) return managed;
    if (!this.scanner) return undefined;
    return this.scanner.getById(runId);
  }

  private requireRunAnywhere(runId: string): Run {
    const run = this.findRunAnywhere(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }
    return run;
  }

  private requireOrAdoptRun(runId: string): Run {
    const managed = this.store.getRun(runId);
    if (managed) return managed;

    const ext = this.scanner?.getById(runId);
    if (!ext) {
      throw new Error(`Run not found: ${runId}`);
    }
    const adopted: Run = structuredClone(ext);
    adopted.source = 'managed';
    if (adopted.status === 'running') {
      adopted.status = 'idle';
      for (const t of adopted.turns) {
        if (t.status === 'running') {
          t.status = 'completed';
          t.endedAt = t.endedAt ?? new Date().toISOString();
        }
      }
    }
    this.store.saveRun(adopted);
    return adopted;
  }

  private hasPendingWork(run: Run): boolean {
    return this.activeSlots.has(run.id) || run.turns.some((t) => t.status === 'queued' || t.status === 'running');
  }

  private notifyIdle(runId: string): void {
    const waiters = this.idleWaiters.get(runId);
    if (!waiters || waiters.size === 0) return;
    for (const fn of Array.from(waiters)) {
      fn();
    }
  }

  private requireRun(runId: string): Run {
    const run = this.store.getRun(runId);
    if (!run) {
      throw new Error(`Run not found: ${runId}`);
    }
    return run;
  }

  private appendEvent(run: Run, turn: Turn, payload: TraceEventPayload): TraceEvent {
    run.lastSeq += 1;
    const event: TraceEvent = {
      seq: run.lastSeq,
      turnId: turn.id,
      ts: new Date().toISOString(),
      ...payload,
    };
    turn.events.push(event);
    run.updatedAt = event.ts;
    return event;
  }

  private pumpQueue(runId: string): void {
    if (this.activeSlots.has(runId)) return;
    const run = this.store.getRun(runId);
    if (!run) return;

    const nextTurn = run.turns.find((t) => t.status === 'queued');
    if (!nextTurn) {
      this.notifyIdle(runId);
      return;
    }

    const now = new Date().toISOString();
    nextTurn.status = 'running';
    nextTurn.startedAt = now;
    run.status = 'running';
    run.updatedAt = now;

    const isResume = Boolean(run.sessionId);
    this.appendEvent(run, nextTurn, {
      kind: 'status',
      status: 'in_progress',
      summary: isResume
        ? `Resuming Codex session ${run.sessionId!.slice(0, 8)}…`
        : 'Starting Codex session…',
    });
    this.store.saveRun(run);

    const slot: ActiveSlot = {
      turnId: nextTurn.id,
      interrupted: false,
      stderrChunks: [],
      handle: null as unknown as RunningProcessHandle,
    };

    const handle = this.adapter.spawnTurn({
      cwd: run.cwd,
      sandbox: run.sandbox,
      model: run.model,
      worktree: run.worktree,
      sessionId: run.sessionId,
      prompt: nextTurn.prompt,
      onSignal: (signal) => this.handleSignal(run.id, nextTurn.id, slot, signal),
      onStderr: (chunk) => {
        slot.stderrChunks.push(chunk);
        // Keep stderr bounded to last ~16KB.
        if (slot.stderrChunks.length > 64) {
          slot.stderrChunks.splice(0, slot.stderrChunks.length - 64);
        }
      },
    });

    slot.handle = handle;
    this.activeSlots.set(run.id, slot);

    void handle.exited.then((exit) => {
      this.finishTurn(run.id, nextTurn.id, slot, exit);
    });
  }

  private handleSignal(runId: string, turnId: string, slot: ActiveSlot, signal: ParsedCodexSignal): void {
    const run = this.store.getRun(runId);
    if (!run) return;
    const turn = run.turns.find((t) => t.id === turnId);
    if (!turn) return;

    if (signal.sessionId) {
      run.sessionId = signal.sessionId;
    }
    if (signal.finalReply !== undefined) {
      turn.finalReply = signal.finalReply;
    }
    if (signal.tokenUsage) {
      turn.tokenUsage = signal.tokenUsage;
    }
    if (signal.turnFailedMessage) {
      slot.turnFailedMessage = signal.turnFailedMessage;
    }
    if (signal.event) {
      if (signal.event.files && signal.event.files.length > 0) {
        mergeFiles(turn.filesTouched, signal.event.files);
      }
      if (signal.event.kind === 'command' && signal.event.detail) {
        const prog = parseProgressFromText(signal.event.detail);
        if (prog) turn.liveProgress = prog;
      }
      this.appendEvent(run, turn, signal.event);
    }

    this.store.saveRun(run);
  }

  private finishTurn(
    runId: string,
    turnId: string,
    slot: ActiveSlot,
    exit: { code: number | null; signal: NodeJS.Signals | null; spawnError?: string },
  ): void {
    this.activeSlots.delete(runId);
    const run = this.store.getRun(runId);
    if (!run) return;
    const turn = run.turns.find((t) => t.id === turnId);
    if (!turn) return;

    const now = new Date().toISOString();
    turn.endedAt = now;

    if (slot.interrupted) {
      turn.status = 'interrupted';
      this.appendEvent(run, turn, {
        kind: 'status',
        status: 'failed',
        summary: 'Turn interrupted',
      });
    } else if (exit.spawnError || slot.turnFailedMessage || (exit.code !== null && exit.code !== 0)) {
      const stderrText = slot.stderrChunks.join('').trim();
      const reason =
        exit.spawnError ??
        slot.turnFailedMessage ??
        (stderrText ? stderrText.split(/\r?\n/).slice(-3).join(' | ') : `Codex exited with code ${exit.code}`);
      turn.status = 'failed';
      turn.errorMessage = reason;
      this.appendEvent(run, turn, {
        kind: 'error',
        status: 'failed',
        summary: `Failed: ${reason.slice(0, 120)}`,
        detail: stderrText || reason,
      });
    } else {
      turn.status = 'completed';
    }

    const hasMoreQueued = run.turns.some((t) => t.status === 'queued');
    if (hasMoreQueued) {
      run.status = 'running';
      run.updatedAt = now;
      this.store.saveRun(run);
      this.pumpQueue(runId);
      return;
    }

    if (turn.status === 'completed') {
      run.status = 'idle';
    } else if (turn.status === 'failed') {
      run.status = 'error';
    } else {
      run.status = 'stopped';
    }
    run.updatedAt = now;
    this.store.saveRun(run);
    this.notifyIdle(runId);
  }

  private buildWaitDigest(run: Run, timedOut: boolean): WaitDigest {
    const activeTurn =
      run.turns.find((t) => t.status === 'running') ?? run.turns[run.turns.length - 1] ?? null;

    const queuedCount = run.turns.filter((t) => t.status === 'queued').length;

    const unseenUserTurns = run.turns.filter((t) => t.sender === 'user' && !t.seenByCat);
    const userInterventions: UserInterventionDigest[] = unseenUserTurns.map((t) => ({
      turnId: t.id,
      index: t.index,
      prompt: t.prompt,
      status: t.status,
      finalReply: t.finalReply,
      errorMessage: t.errorMessage,
      filesTouched: t.filesTouched,
    }));

    if (unseenUserTurns.length > 0) {
      for (const t of unseenUserTurns) {
        t.seenByCat = true;
      }
      this.store.saveRun(run);
    }

    let currentPhase = 'idle';
    const recentCommands: Array<{ command: string; status?: string; exitCode?: number }> = [];

    if (activeTurn) {
      const lastEvt = activeTurn.events[activeTurn.events.length - 1];
      currentPhase = lastEvt?.summary ?? activeTurn.status;

      const cmdById = new Map<string, { command: string; status?: string; exitCode?: number }>();
      let anonymousIdx = 0;
      for (const evt of activeTurn.events) {
        if (evt.kind === 'command' && evt.command) {
          const key = evt.itemId ?? `anon-${anonymousIdx++}`;
          cmdById.set(key, {
            command: evt.command,
            status: evt.status,
            exitCode: evt.exitCode,
          });
        }
      }
      recentCommands.push(...Array.from(cmdById.values()).slice(-6));
    }

    const elapsedMs = activeTurn?.startedAt
      ? (activeTurn.endedAt ? Date.parse(activeTurn.endedAt) : Date.now()) -
        Date.parse(activeTurn.startedAt)
      : 0;

    let guidanceHint: string;
    if (timedOut && run.status === 'running') {
      guidanceHint = `Dragon is still running (${currentPhase}). Call dragon_wait again to continue monitoring, or dragon_ride(action="stop") to intervene.`;
    } else if (run.status === 'error') {
      guidanceHint = `Dragon turn failed: ${activeTurn?.errorMessage ?? 'unknown error'}. Use dragon_inspect for details or dragon_ride(action="reply") to guide a fix.`;
    } else if (run.status === 'stopped') {
      guidanceHint = 'Dragon was stopped. Send a follow-up with dragon_ride(action="reply") if you want to continue.';
    } else {
      guidanceHint =
        userInterventions.length > 0
          ? 'Dragon finished. Note: the user sent direct instructions to Dragon during this run — review userInterventions and align with them.'
          : 'Dragon finished. Review changed files or send a follow-up with dragon_ride(action="reply").';
    }

    return {
      runId: run.id,
      title: run.title,
      runStatus: run.status,
      sessionId: run.sessionId,
      timedOut,
      activeTurn: activeTurn
        ? {
            id: activeTurn.id,
            index: activeTurn.index,
            sender: activeTurn.sender,
            status: activeTurn.status,
            elapsedMs: Math.max(0, elapsedMs),
            currentPhase,
            recentCommands,
            filesTouched: activeTurn.filesTouched,
            finalReply: activeTurn.finalReply,
            errorMessage: activeTurn.errorMessage,
          }
        : null,
      queuedCount,
      userInterventions,
      guidanceHint,
    };
  }
}
