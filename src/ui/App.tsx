import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppStateSnapshot,
  FileTouch,
  JobKind,
  PollResponse,
  QueueMode,
  Run,
  RunDiffResponse,
  RunSummary,
  SandboxMode,
  TraceEvent,
  TrackedJob,
  Turn,
} from '../shared/types.js';
import { riderBridge, type ThemeMode } from './bridge.js';
import { ActivityStream } from './components/ActivityStream.js';
import { Composer } from './components/Composer.js';
import { DiffReview } from './components/DiffReview.js';
import {
  AntigravityIcon,
  BranchIcon,
  CodexIcon,
  GaugeIcon,
  MoonIcon,
  PlusIcon,
  RadarIcon,
  RefreshIcon,
  SearchIcon,
  SidebarToggleIcon,
  SunIcon,
} from './components/Icons.js';
import { JumpPalette } from './components/JumpPalette.js';
import { NewPodModal } from './components/NewPodModal.js';
import { JobProgressTray } from './components/ProgressCard.js';
import { Sidebar, groupRunsIntoFolders } from './components/Sidebar.js';
import { TrackJobModal } from './components/TrackJobModal.js';
import {
  type BulkFoldSignal,
  type DrawerToggleSignal,
  TurnCard,
} from './components/TurnCard.js';

type WorkspaceTab = 'dialogue' | 'activity' | 'review';

const VISIBLE_TURNS_STEP = 12;

function mergePollIntoRun(prev: Run | null, poll: PollResponse): Run | null {
  if (!poll.run) return prev;
  const incomingRun = poll.run;

  const prevTurnById = new Map<string, Turn>();
  if (prev && prev.id === incomingRun.id) {
    for (const turn of prev.turns) {
      prevTurnById.set(turn.id, turn);
    }
  }

  const newEventsByTurn = new Map<string, TraceEvent[]>();
  for (const evt of poll.newEvents) {
    const list = newEventsByTurn.get(evt.turnId) ?? [];
    list.push(evt);
    newEventsByTurn.set(evt.turnId, list);
  }

  let anyTurnChanged = !prev || prev.id !== incomingRun.id || prev.turns.length !== incomingRun.turns.length;

  const mergedTurns = incomingRun.turns.map((header) => {
    const prevTurn = prevTurnById.get(header.id);
    const added = newEventsByTurn.get(header.id);

    if (
      prevTurn &&
      (!added || added.length === 0) &&
      prevTurn.status === header.status &&
      prevTurn.finalReply === header.finalReply &&
      prevTurn.errorMessage === header.errorMessage &&
      prevTurn.endedAt === header.endedAt &&
      prevTurn.prompt === header.prompt &&
      prevTurn.filesTouched.length === header.filesTouched.length &&
      prevTurn.tokenUsage?.outputTokens === header.tokenUsage?.outputTokens &&
      prevTurn.liveProgress?.updatedAt === header.liveProgress?.updatedAt
    ) {
      // Preserve exact referential identity so React.memo(TurnCard) skips re-rendering unchanged turns.
      return prevTurn;
    }

    anyTurnChanged = true;
    const baseEvents = prevTurn ? [...prevTurn.events] : [];
    if (added && added.length > 0) {
      for (const evt of added) {
        if (!baseEvents.some((existing) => existing.seq === evt.seq)) {
          baseEvents.push(evt);
        }
      }
      baseEvents.sort((a, b) => a.seq - b.seq);
    }

    return { ...header, events: baseEvents };
  });

  if (
    prev &&
    !anyTurnChanged &&
    prev.status === incomingRun.status &&
    prev.lastSeq === incomingRun.lastSeq &&
    prev.updatedAt === incomingRun.updatedAt
  ) {
    return prev;
  }

  return {
    ...incomingRun,
    turns: mergedTurns,
  };
}

function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

function projectNameFromCwd(cwd: string): string {
  const parts = cwd.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || cwd || 'workspace';
}

export const App: React.FC = () => {
  const initialBridge = riderBridge.getState();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const activeRunIdRef = useRef<string | null>(initialBridge.snapshot?.activeRun?.id ?? null);
  const lastSeqRef = useRef<number>(initialBridge.snapshot?.activeRun?.lastSeq ?? 0);
  const stateSignatureRef = useRef<string | undefined>(initialBridge.snapshot?.stateSignature);
  const conversationIdRef = useRef<string | undefined>(initialBridge.snapshot?.conversationId);
  const pickerRef = useRef<HTMLDetailsElement | null>(null);

  const [theme, setTheme] = useState<ThemeMode>(initialBridge.theme);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [connected, setConnected] = useState(initialBridge.connected);
  const [hydrated, setHydrated] = useState(initialBridge.hydrated);
  const [canTellCat, setCanTellCat] = useState(initialBridge.canTellCat);
  const [runs, setRuns] = useState<RunSummary[]>(initialBridge.snapshot?.runs ?? []);
  const [jobs, setJobs] = useState<TrackedJob[]>(initialBridge.snapshot?.jobs ?? []);
  const [conversationId, setConversationId] = useState<string | undefined>(
    initialBridge.snapshot?.conversationId,
  );
  const [activeRun, setActiveRun] = useState<Run | null>(initialBridge.snapshot?.activeRun ?? null);
  const [visibleTurnCount, setVisibleTurnCount] = useState(VISIBLE_TURNS_STEP);

  const [tab, setTab] = useState<WorkspaceTab>('dialogue');
  const [expandThinking, setExpandThinking] = useState(false);
  const [expandExec, setExpandExec] = useState(false);
  const [thinkingSignal, setThinkingSignal] = useState<DrawerToggleSignal | null>(null);
  const [execSignal, setExecSignal] = useState<DrawerToggleSignal | null>(null);
  const [bulkFold, setBulkFold] = useState<BulkFoldSignal | null>(null);
  const [autoFollow, setAutoFollow] = useState(true);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newPodOpen, setNewPodOpen] = useState(false);
  const [trackJobOpen, setTrackJobOpen] = useState(false);
  const [diffData, setDiffData] = useState<RunDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [creatingPod, setCreatingPod] = useState(false);
  const [trackingJob, setTrackingJob] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [compactQuery, setCompactQuery] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // Global Cmd+K / Ctrl+K shortcut for Quick Jump Palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const applySnapshot = useCallback((snap: AppStateSnapshot | undefined) => {
    if (!snap) return;
    setHydrated(true);
    if (snap.conversationId) {
      conversationIdRef.current = snap.conversationId;
      setConversationId(snap.conversationId);
    }
    if (snap.stateSignature) stateSignatureRef.current = snap.stateSignature;
    if (Array.isArray(snap.runs)) setRuns(snap.runs);
    if (Array.isArray(snap.jobs)) setJobs(snap.jobs);
    if (snap.activeRun) {
      const switched = activeRunIdRef.current !== snap.activeRun.id;
      activeRunIdRef.current = snap.activeRun.id;
      lastSeqRef.current = snap.activeRun.lastSeq;
      setActiveRun(snap.activeRun);
      if (switched) {
        setVisibleTurnCount(VISIBLE_TURNS_STEP);
      }
    } else if (snap.activeRun === null) {
      activeRunIdRef.current = null;
      lastSeqRef.current = 0;
      setActiveRun(null);
      setVisibleTurnCount(VISIBLE_TURNS_STEP);
    }
  }, []);

  const loadDiff = useCallback(async (runId: string) => {
    setDiffLoading(true);
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_get_diff',
        arguments: { runId },
      });
      if (res.structuredContent) {
        setDiffData(res.structuredContent as unknown as RunDiffResponse);
      }
    } catch {
      // Keep previous diff on transient error.
    } finally {
      setDiffLoading(false);
    }
  }, []);

  // Subscribe to early-connect bridge singleton (MCP handshake already started before React mounted)
  useEffect(() => {
    const sync = (s = riderBridge.getState()) => {
      setConnected(s.connected);
      setCanTellCat(s.canTellCat);
      setTheme(s.theme);
      if (s.hydrated) setHydrated(true);
      if (s.snapshot) applySnapshot(s.snapshot);
    };
    sync();
    return riderBridge.subscribe(sync);
  }, [applySnapshot]);

  // Auto-load diff when switching to Review tab or active pod changes
  useEffect(() => {
    if (tab === 'review' && activeRun?.id && connected) {
      void loadDiff(activeRun.id);
    }
  }, [tab, activeRun?.id, activeRun?.status, connected, loadDiff]);

  const hasRunningJobs = jobs.some((j) => j.status === 'running');

  // Live clock for ticking elapsed timer while running
  useEffect(() => {
    if (activeRun?.status !== 'running' && !hasRunningJobs) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeRun?.status, hasRunningJobs]);

  // Visibility-aware incremental polling loop with zero-rerender unchanged fast path
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const isFast = () => activeRun?.status === 'running' || hasRunningJobs;

    const schedule = (delayMs?: number) => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), delayMs ?? (isFast() ? 650 : 4000));
    };

    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) {
        schedule(4000);
        return;
      }

      const currentRunId = activeRunIdRef.current;
      try {
        if (currentRunId) {
          const res = await riderBridge.app.callServerTool({
            name: 'app_poll_run',
            arguments: {
              runId: currentRunId,
              afterSeq: lastSeqRef.current,
              knownSignature: stateSignatureRef.current,
            },
          });
          if (!cancelled && res.structuredContent) {
            const poll = res.structuredContent as unknown as PollResponse;
            if (poll.stateSignature) stateSignatureRef.current = poll.stateSignature;
            if (!poll.unchanged && poll.run) {
              lastSeqRef.current = poll.lastSeq;
              if (Array.isArray(poll.runs)) setRuns(poll.runs);
              if (Array.isArray(poll.jobs)) setJobs(poll.jobs);
              setActiveRun((prev) => mergePollIntoRun(prev, poll));
            }
          }
        } else {
          const res = await riderBridge.app.callServerTool({
            name: 'app_get_state',
            arguments: {
              conversationId: conversationIdRef.current,
              maxTurns: 12,
              slimDetails: true,
            },
          });
          if (!cancelled && res.structuredContent) {
            const snap = res.structuredContent as unknown as AppStateSnapshot;
            if (!snap.stateSignature || snap.stateSignature !== stateSignatureRef.current) {
              applySnapshot(snap);
            }
          }
        }
      } catch {
        // Keep polling resilient across transient host reconnects.
      }

      schedule();
    };

    const onVisibility = () => {
      if (!document.hidden && !cancelled) {
        schedule(120);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    schedule();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer) clearTimeout(timer);
    };
  }, [connected, activeRun?.status, hasRunningJobs, applySnapshot]);

  // Auto-scroll timeline when autoFollow + pinned to bottom
  useEffect(() => {
    if (tab === 'review' || !autoFollow) return;
    const el = bodyRef.current;
    if (el && pinnedToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowScrollBtn(false);
    } else if (el && activeRun?.status === 'running') {
      setShowScrollBtn(true);
    }
  }, [activeRun?.lastSeq, activeRun?.turns.length, activeRun?.status, tab, autoFollow]);

  const handleScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 56;
    pinnedToBottomRef.current = atBottom;
    if (atBottom) setShowScrollBtn(false);
  };

  const scrollToBottom = () => {
    const el = bodyRef.current;
    if (!el) return;
    pinnedToBottomRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setShowScrollBtn(false);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_get_state',
        arguments: {
          conversationId: conversationIdRef.current,
          activeRunId: activeRunIdRef.current ?? undefined,
          forceScan: true,
          maxTurns: visibleTurnCount,
          slimDetails: true,
        },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
      }
      if (tab === 'review' && activeRunIdRef.current) {
        await loadDiff(activeRunIdRef.current);
      }
      showToast('Synced sessions & job progress');
    } catch (err) {
      showToast(`Refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSelectRun = async (runId: string) => {
    if (pickerRef.current) pickerRef.current.open = false;
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_get_state',
        arguments: {
          conversationId: conversationIdRef.current,
          activeRunId: runId,
          maxTurns: VISIBLE_TURNS_STEP,
          slimDetails: true,
        },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
        setDiffData(null);
        pinnedToBottomRef.current = true;
      }
    } catch (err) {
      showToast(`Failed to switch session: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleLoadEarlierTurns = async () => {
    const nextMax = visibleTurnCount + VISIBLE_TURNS_STEP;
    setVisibleTurnCount(nextMax);
    if (activeRun?.id) {
      try {
        const res = await riderBridge.app.callServerTool({
          name: 'app_get_state',
          arguments: {
            conversationId: conversationIdRef.current,
            activeRunId: activeRun.id,
            maxTurns: nextMax,
            slimDetails: true,
          },
        });
        if (res.structuredContent) {
          applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
        }
      } catch {
        // Keep currently loaded turns visible.
      }
    }
  };

  const handleLoadEventDetail = useCallback((seq: number) => {
    const runId = activeRunIdRef.current;
    if (!runId) return;
    void riderBridge.app
      .callServerTool({
        name: 'app_get_event_detail',
        arguments: { runId, seq },
      })
      .then((res) => {
        const sc = res.structuredContent as { runId?: string; seq?: number; detail?: string } | undefined;
        if (sc && sc.runId === runId && typeof sc.detail === 'string') {
          setActiveRun((prev) => {
            if (!prev || prev.id !== runId) return prev;
            return {
              ...prev,
              turns: prev.turns.map((turn) => {
                if (!turn.events.some((e) => e.seq === seq)) return turn;
                return {
                  ...turn,
                  events: turn.events.map((e) =>
                    e.seq === seq ? { ...e, detail: sc.detail, hasDetail: false } : e,
                  ),
                };
              }),
            };
          });
        }
      })
      .catch(() => {
        // Non-fatal; user can retry opening.
      });
  }, []);

  const handleCreatePod = async (params: {
    title: string;
    prompt: string;
    cwd: string;
    sandbox: SandboxMode;
    worktree: boolean;
  }) => {
    setCreatingPod(true);
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_create_run',
        arguments: {
          ...params,
          conversationId: conversationIdRef.current,
        },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
        setTab('dialogue');
        pinnedToBottomRef.current = true;
      }
      showToast(`Launched pod "${params.title}"`);
    } catch (err) {
      showToast(`Could not launch pod: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreatingPod(false);
    }
  };

  const handleTrackJob = async (params: {
    title: string;
    kind: JobKind;
    logPath?: string;
    total?: number;
    unit?: string;
  }) => {
    setTrackingJob(true);
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_track_job',
        arguments: {
          ...params,
          conversationId: conversationIdRef.current,
          runId: activeRunIdRef.current ?? undefined,
        },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
      }
      showToast(`Tracking "${params.title}"`);
    } catch (err) {
      showToast(`Could not track job: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTrackingJob(false);
    }
  };

  const handleDismissJob = useCallback(
    (jobId: string) => {
      void riderBridge.app
        .callServerTool({
          name: 'app_remove_job',
          arguments: {
            jobId,
            conversationId: conversationIdRef.current,
            activeRunId: activeRunIdRef.current ?? undefined,
          },
        })
        .then((res) => {
          if (res.structuredContent) {
            applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
          }
        })
        .catch((err) => {
          showToast(`Dismiss failed: ${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [applySnapshot, showToast],
  );

  const handleStop = async () => {
    if (!activeRun) return;
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_stop_run',
        arguments: { runId: activeRun.id },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
      }
      showToast('Stop signal sent to Dragon');
    } catch (err) {
      showToast(`Stop failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSendCat = async (message: string) => {
    setSending(true);
    try {
      const prefix = activeRun
        ? `[Cat Ride Dragon · "${activeRun.title}" (${activeRun.id})]\n`
        : '[Cat Ride Dragon]\n';
      await riderBridge.app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: `${prefix}${message}` }],
      });
      showToast('Sent guidance to Antigravity (Cat)');
    } catch (err) {
      showToast(`Could not message Cat: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  };

  const handleSendDragon = async (message: string, mode: QueueMode) => {
    if (!activeRun) return;
    setSending(true);
    try {
      const res = await riderBridge.app.callServerTool({
        name: 'app_send_dragon',
        arguments: { runId: activeRun.id, prompt: message, mode },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
        setTab('dialogue');
      }
      pinnedToBottomRef.current = true;
    } catch (err) {
      showToast(`Could not send to Dragon: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  };

  const handleOpenFile = useCallback(
    async (file: FileTouch) => {
      const ok = await riderBridge.openFileInAuxPane(toFileUri(file.path));
      if (!ok) {
        showToast(`File: ${file.path}`);
      }
    },
    [showToast],
  );

  const handleOpenLink = useCallback(
    (url: string) => {
      if (riderBridge.app.getHostCapabilities()?.openLinks) {
        void riderBridge.app.openLink({ url }).catch(() => showToast(url));
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    [showToast],
  );

  const handleCopyText = useCallback(
    (text: string, label: string) => {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(text)
          .then(() => showToast(`Copied ${label}`))
          .catch(() => showToast(`${label}: ${text.slice(0, 40)}`));
      } else {
        showToast(`${label}: ${text.slice(0, 40)}`);
      }
    },
    [showToast],
  );

  const filesCount = useMemo(() => {
    if (diffData && diffData.runId === activeRun?.id) return diffData.files.length;
    if (!activeRun) return 0;
    const paths = new Set<string>();
    for (const turn of activeRun.turns) {
      for (const f of turn.filesTouched) paths.add(f.path);
    }
    return paths.size;
  }, [activeRun, diffData]);

  const compactFolders = useMemo(() => {
    const q = compactQuery.trim().toLowerCase();
    const filtered = q
      ? runs.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            r.cwd.toLowerCase().includes(q) ||
            (r.model && r.model.toLowerCase().includes(q)) ||
            (r.gitBranch && r.gitBranch.toLowerCase().includes(q)),
        )
      : runs;
    return groupRunsIntoFolders(filtered, conversationId);
  }, [runs, compactQuery, conversationId]);
  const isExternal = activeRun?.source === 'external';
  const projectLabel = activeRun ? projectNameFromCwd(activeRun.cwd) : 'Cat Ride Dragon';

  return (
    <div className={`crd-shell ${sidebarHidden ? 'sidebar-collapsed' : ''}`}>
      {/* Full-Height Warm Editorial Left Sidebar */}
      <Sidebar
        runs={runs}
        activeRunId={activeRun?.id}
        conversationId={conversationId}
        onSelectRun={(id) => void handleSelectRun(id)}
        onNewPod={() => setNewPodOpen(true)}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      {/* Main Chat Canvas Pane */}
      <div className="chat-pane">
        {/* Compact Switcher shown on narrow side panes (< 720px) */}
        <div className="compact-switcher">
          <details className="task-picker" ref={pickerRef}>
            <summary>
              <span className="task-avatar">
                {activeRun?.source === 'external' ? (
                  <RadarIcon className="mini-icon mini-ext" />
                ) : (
                  <CodexIcon className="mini-icon" />
                )}
              </span>
              <span className="task-trigger-title">
                {activeRun ? activeRun.title : 'Select Codex session…'}
              </span>
              {activeRun?.status === 'running' && <span className="status-dot running" />}
              <span className="task-count">{runs.length}</span>
            </summary>

            <div className="task-options">
              <div className="task-options-search">
                <SearchIcon className="search-icon" />
                <input
                  type="search"
                  className="ctrl-input"
                  value={compactQuery}
                  onChange={(e) => setCompactQuery(e.target.value)}
                  placeholder="Filter sessions…"
                />
              </div>
              {compactFolders.length === 0 ? (
                <div className="empty-side">No matching sessions.</div>
              ) : (
                compactFolders.map((folder) => {
                  const hasRunning = folder.runs.some((i) => i.status === 'running');
                  const hasActive = folder.runs.some((i) => i.id === activeRun?.id);
                  return (
                    <details
                      key={folder.key}
                      className="task-section"
                      open={folder.kind === 'current-chat' || hasActive || hasRunning || compactFolders.length <= 2}
                    >
                      <summary className="task-group">
                        <span>{folder.label}</span>
                        <span className="proj-count">{folder.runs.length}</span>
                      </summary>
                      {folder.runs.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className="task-option"
                          aria-current={r.id === activeRun?.id ? 'true' : undefined}
                          onClick={() => void handleSelectRun(r.id)}
                        >
                          <span
                            className={`status-dot ${
                              r.status === 'running' ? 'running' : r.status === 'error' ? 'error' : 'done'
                            }`}
                          />
                          <span className="task-copy">
                            <span className="task-title">{r.title}</span>
                            <small>
                              {r.source === 'external' ? 'Background · ' : ''}
                              {r.model || r.sandbox} · {r.turnCount} turns
                            </small>
                          </span>
                        </button>
                      ))}
                    </details>
                  );
                })
              )}
            </div>
          </details>
          <button
            type="button"
            className="icon-btn"
            title="New Codex pod"
            onClick={() => setNewPodOpen(true)}
          >
            <PlusIcon />
          </button>
        </div>

        {/* Single Calm Editorial Chat Header */}
        <header className="chat-header">
          <div className="header-left">
            <button
              type="button"
              className="icon-btn desktop-only"
              title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
              onClick={() => setSidebarHidden((v) => !v)}
            >
              <SidebarToggleIcon />
            </button>

            <div className="thread-meta">
              <div className="thread-title-row">
                <span className="thread-name" title={activeRun?.cwd || projectLabel}>
                  {projectLabel}
                </span>
                {activeRun?.status === 'running' && <span className="header-run-dot" />}
                {activeRun?.gitBranch && (
                  <span className="crd-branch-chip">
                    <BranchIcon />
                    <span>{activeRun.gitBranch}</span>
                  </span>
                )}
                {isExternal && <span className="crd-source-chip external">BG</span>}
              </div>
              {activeRun && (
                <div className="thread-sub">
                  <span className="who">
                    <CodexIcon className="mini-icon" />
                    <span>Codex</span>
                  </span>
                  <span className="info">
                    {activeRun.model ? `${activeRun.model} · ` : ''}
                    {activeRun.sandbox} · {activeRun.turns.length} turn
                    {activeRun.turns.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="header-controls">
            <button
              type="button"
              className={`follow-toggle ${hasRunningJobs ? 'has-jobs' : ''}`}
              title="Track a training or download progress bar with ETA"
              onClick={() => setTrackJobOpen(true)}
            >
              <GaugeIcon className="crd-icon-xs" />
              <span className="follow-long">Progress</span>
              {jobs.length > 0 && <span className="follow-badge">{jobs.length}</span>}
            </button>

            <button
              type="button"
              className="follow-toggle"
              aria-pressed={autoFollow}
              title="Auto-follow live output"
              onClick={() => {
                const next = !autoFollow;
                setAutoFollow(next);
                if (next) scrollToBottom();
              }}
            >
              <span>{autoFollow ? '↓' : '—'}</span>
              <span className="follow-long">Follow</span>
            </button>

            <button
              type="button"
              className="icon-btn"
              title="Quick Jump (⌘K / Ctrl+K)"
              onClick={() => setPaletteOpen(true)}
            >
              <SearchIcon className="crd-icon-sm" />
            </button>

            <button
              type="button"
              className="icon-btn"
              title={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? <MoonIcon /> : <SunIcon />}
            </button>

            <button
              type="button"
              className={`icon-btn ${refreshing ? 'spinning' : ''}`}
              title="Rescan managed & background Codex sessions"
              onClick={() => void handleRefresh()}
            >
              <RefreshIcon />
            </button>
          </div>
        </header>

        {/* Sub-Toolbar: Dialogue / Activity / Review + Thinking / Exec / Fold pills */}
        {activeRun && (
          <div className="crd-subbar">
            <div className="crd-tabs" role="tablist" aria-label="Workspace view">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'dialogue'}
                className={`crd-tab-btn ${tab === 'dialogue' ? 'active' : ''}`}
                onClick={() => setTab('dialogue')}
              >
                Dialogue
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'activity'}
                className={`crd-tab-btn ${tab === 'activity' ? 'active' : ''}`}
                onClick={() => setTab('activity')}
              >
                Activity
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'review'}
                className={`crd-tab-btn ${tab === 'review' ? 'active' : ''}`}
                onClick={() => setTab('review')}
              >
                Review{filesCount > 0 ? ` (${filesCount})` : ''}
              </button>
            </div>

            <div className="crd-toolbar-right">
              {tab === 'dialogue' && (
                <>
                  <button
                    type="button"
                    className={`crd-toggle-pill ${expandThinking ? 'on' : ''}`}
                    onClick={() => {
                      const next = !expandThinking;
                      setExpandThinking(next);
                      setThinkingSignal((prev) => ({
                        expanded: next,
                        version: (prev?.version ?? 0) + 1,
                      }));
                    }}
                    title="Unfold or fold thinking & intermediate updates (folded by default)"
                  >
                    Thinking
                  </button>
                  <button
                    type="button"
                    className={`crd-toggle-pill ${expandExec ? 'on' : ''}`}
                    onClick={() => {
                      const next = !expandExec;
                      setExpandExec(next);
                      setExecSignal((prev) => ({
                        expanded: next,
                        version: (prev?.version ?? 0) + 1,
                      }));
                    }}
                    title="Unfold or fold execution trail (folded by default)"
                  >
                    Exec
                  </button>
                  <button
                    type="button"
                    className="crd-toggle-pill"
                    onClick={() =>
                      setBulkFold((prev) => ({
                        mode: prev?.mode === 'folded' ? 'expanded' : 'folded',
                        version: (prev?.version ?? 0) + 1,
                      }))
                    }
                    title="Fold or unfold all prompts and final answers"
                  >
                    {bulkFold?.mode === 'folded' ? 'Unfold' : 'Fold'}
                  </button>
                </>
              )}
              {activeRun.status === 'running' && !isExternal && (
                <button type="button" className="crd-stop-btn" onClick={() => void handleStop()}>
                  ■ Stop
                </button>
              )}
            </div>
          </div>
        )}

        {/* Pinned Training / Download Progress Bar Tray */}
        <JobProgressTray jobs={jobs} onDismissJob={handleDismissJob} />

        {/* Main Chat / Activity / Review Scroll Area */}
        <main className="chat-scroll" ref={bodyRef} onScroll={handleScroll}>
          {!hydrated ? (
            <div className="chat-feed crd-skeleton-feed" aria-busy="true" aria-label="Loading sessions">
              <div className="crd-skeleton crd-skeleton-bubble" />
              <div className="crd-skeleton crd-skeleton-pill" />
              <div className="crd-skeleton crd-skeleton-card" />
            </div>
          ) : !activeRun ? (
            <div className="crd-empty">
              <div className="brand-medallions">
                <span className="medal medal-ag">
                  <AntigravityIcon className="medal-svg-ag" />
                </span>
                <span className="medal medal-gpt">
                  <CodexIcon className="medal-svg-cx" />
                </span>
              </div>
              <h3>Antigravity × Codex</h3>
              <p>
                Watch Cat ↔ Dragon dialogue, execution timelines, inline diff review, and live
                training/download progress with ETA.
              </p>
              <div className="crd-empty-actions">
                <button type="button" className="crd-btn-primary" onClick={() => setNewPodOpen(true)}>
                  <PlusIcon />
                  <span>New Codex Pod</span>
                </button>
                <button type="button" className="crd-btn-ghost" onClick={() => setTrackJobOpen(true)}>
                  <GaugeIcon />
                  <span>Track Training / Download</span>
                </button>
              </div>
            </div>
          ) : tab === 'review' ? (
            <div className="chat-feed">
              <DiffReview
                diffData={diffData}
                loading={diffLoading}
                canTellCat={canTellCat}
                sending={sending}
                onRefresh={() => void loadDiff(activeRun.id)}
                onOpenFile={(file) => void handleOpenFile(file)}
                onSendReviewToDragon={(prompt) => handleSendDragon(prompt, 'queue')}
                onSendReviewToCat={handleSendCat}
              />
            </div>
          ) : tab === 'activity' ? (
            <div className="chat-feed">
              <ActivityStream
                run={activeRun}
                onOpenLink={handleOpenLink}
                onCopyText={handleCopyText}
                onLoadEventDetail={handleLoadEventDetail}
              />
            </div>
          ) : (
            <div className="chat-feed">
              {(() => {
                const activeSummary = runs.find((r) => r.id === activeRun.id);
                const totalKnownTurns = Math.max(
                  activeRun.totalTurnCount ?? activeRun.turns.length,
                  activeSummary?.turnCount ?? 0,
                );
                const startIdx = Math.max(0, activeRun.turns.length - visibleTurnCount);
                const visibleTurns = activeRun.turns.slice(startIdx);
                const hiddenCount = Math.max(0, totalKnownTurns - visibleTurns.length);
                return (
                  <>
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        className="crd-load-more-btn"
                        onClick={() => void handleLoadEarlierTurns()}
                      >
                        Load earlier turns ({hiddenCount} hidden)
                      </button>
                    )}
                    {visibleTurns.map((turn, idx) => (
                      <TurnCard
                        key={turn.id}
                        turn={turn}
                        model={activeRun.model}
                        isLatest={idx === visibleTurns.length - 1}
                        defaultExpandThinking={expandThinking}
                        defaultExpandExec={expandExec}
                        thinkingSignal={thinkingSignal}
                        execSignal={execSignal}
                        bulkFold={bulkFold}
                        nowMs={turn.status === 'running' ? nowMs : 0}
                        onOpenFile={handleOpenFile}
                        onOpenLink={handleOpenLink}
                        onCopyText={handleCopyText}
                        onLoadEventDetail={handleLoadEventDetail}
                      />
                    ))}
                  </>
                );
              })()}
            </div>
          )}
        </main>

        {showScrollBtn && (
          <button type="button" className="crd-scroll-pill" onClick={scrollToBottom}>
            ↓ Jump to live
          </button>
        )}

        <Composer
          hasActiveRun={Boolean(activeRun)}
          isExternal={Boolean(isExternal)}
          isRunning={activeRun?.status === 'running'}
          canTellCat={canTellCat}
          sending={sending}
          onSendCat={handleSendCat}
          onSendDragon={handleSendDragon}
        />
      </div>

      <JumpPalette
        open={paletteOpen}
        runs={runs}
        activeRunId={activeRun?.id}
        onClose={() => setPaletteOpen(false)}
        onSelectRun={(id) => void handleSelectRun(id)}
        onNewPod={() => setNewPodOpen(true)}
        onTrackJob={() => setTrackJobOpen(true)}
        onRefresh={() => void handleRefresh()}
        onOpenReview={() => setTab('review')}
      />

      <NewPodModal
        open={newPodOpen}
        defaultCwd={activeRun?.cwd ?? '/home'}
        creating={creatingPod}
        onClose={() => setNewPodOpen(false)}
        onCreate={handleCreatePod}
      />

      <TrackJobModal
        open={trackJobOpen}
        defaultCwd={activeRun?.cwd ?? '/home'}
        submitting={trackingJob}
        onClose={() => setTrackJobOpen(false)}
        onTrack={handleTrackJob}
      />

      {toast && <div className="crd-toast">{toast}</div>}
    </div>
  );
};
