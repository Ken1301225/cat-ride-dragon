import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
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
} from '../shared/types.js';
import { ActivityStream } from './components/ActivityStream.js';
import { Composer } from './components/Composer.js';
import { DiffReview } from './components/DiffReview.js';
import {
  BranchIcon,
  BrandIcon,
  PlusIcon,
  RadarIcon,
  RefreshIcon,
  SearchIcon,
} from './components/Icons.js';
import { JumpPalette } from './components/JumpPalette.js';
import { NewPodModal } from './components/NewPodModal.js';
import {
  type BulkFoldSignal,
  type DrawerToggleSignal,
  TurnCard,
} from './components/TurnCard.js';

type WorkspaceTab = 'dialogue' | 'activity' | 'review';

const TogglePaneResultSchema = z.object({ isError: z.boolean().optional() }).passthrough();

function mergePollIntoRun(prev: Run | null, poll: PollResponse): Run {
  const existingEventsByTurn = new Map<string, TraceEvent[]>();
  if (prev && prev.id === poll.run.id) {
    for (const turn of prev.turns) {
      existingEventsByTurn.set(turn.id, [...turn.events]);
    }
  }

  for (const evt of poll.newEvents) {
    const list = existingEventsByTurn.get(evt.turnId) ?? [];
    if (!list.some((existing) => existing.seq === evt.seq)) {
      list.push(evt);
    }
    existingEventsByTurn.set(evt.turnId, list);
  }

  return {
    ...poll.run,
    turns: poll.run.turns.map((header) => {
      const events = existingEventsByTurn.get(header.id) ?? [];
      events.sort((a, b) => a.seq - b.seq);
      return { ...header, events };
    }),
  };
}

function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

function formatShortCwd(cwd: string): string {
  const parts = cwd.split(/[/\\]/).filter(Boolean);
  if (parts.length <= 2) return cwd;
  return `…/${parts.slice(-2).join('/')}`;
}

function formatElapsed(startedAt?: string, nowMs?: number): string {
  if (!startedAt || !nowMs) return '';
  const secs = Math.max(0, Math.floor((nowMs - Date.parse(startedAt)) / 1000));
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
}

const VISIBLE_TURNS_STEP = 12;

export const App: React.FC = () => {
  const appRef = useRef<McpApp | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const activeRunIdRef = useRef<string | null>(null);
  const lastSeqRef = useRef<number>(0);
  const conversationIdRef = useRef<string | undefined>(undefined);
  const hydratedRef = useRef(false);

  const [connected, setConnected] = useState(false);
  const [canTellCat, setCanTellCat] = useState(false);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [activeRun, setActiveRun] = useState<Run | null>(null);
  const [visibleTurnCount, setVisibleTurnCount] = useState(VISIBLE_TURNS_STEP);
  const [fullHistoryLoaded, setFullHistoryLoaded] = useState(false);
  const [tab, setTab] = useState<WorkspaceTab>('dialogue');
  const [expandThinking, setExpandThinking] = useState(false);
  const [expandExec, setExpandExec] = useState(false);
  const [thinkingSignal, setThinkingSignal] = useState<DrawerToggleSignal | null>(null);
  const [execSignal, setExecSignal] = useState<DrawerToggleSignal | null>(null);
  const [bulkFold, setBulkFold] = useState<BulkFoldSignal | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newPodOpen, setNewPodOpen] = useState(false);
  const [diffData, setDiffData] = useState<RunDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [creatingPod, setCreatingPod] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // Global Cmd+K / Ctrl+K shortcut for Orca Jump Palette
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

  const applySnapshot = useCallback((snap: AppStateSnapshot | undefined, isFull = false) => {
    if (!snap) return;
    hydratedRef.current = true;
    if (snap.conversationId) conversationIdRef.current = snap.conversationId;
    if (Array.isArray(snap.runs)) setRuns(snap.runs);
    if (snap.activeRun) {
      const switched = activeRunIdRef.current !== snap.activeRun.id;
      activeRunIdRef.current = snap.activeRun.id;
      lastSeqRef.current = snap.activeRun.lastSeq;
      setActiveRun(snap.activeRun);
      if (switched) {
        setVisibleTurnCount(VISIBLE_TURNS_STEP);
        setFullHistoryLoaded(isFull);
      } else if (isFull) {
        setFullHistoryLoaded(true);
      }
    } else if (snap.activeRun === null) {
      activeRunIdRef.current = null;
      lastSeqRef.current = 0;
      setActiveRun(null);
      setVisibleTurnCount(VISIBLE_TURNS_STEP);
      setFullHistoryLoaded(true);
    }
  }, []);

  const loadDiff = useCallback(async (runId: string) => {
    const app = appRef.current;
    if (!app) return;
    setDiffLoading(true);
    try {
      const res = await app.callServerTool({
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

  // Connect to Antigravity host via @modelcontextprotocol/ext-apps
  useEffect(() => {
    const app = new McpApp({ name: 'Cat Ride Dragon', version: '1.0.0' }, {});
    appRef.current = app;

    app.ontoolresult = (result) => {
      const sc = result.structuredContent as AppStateSnapshot | undefined;
      if (sc && ('runs' in sc || 'activeRun' in sc)) {
        applySnapshot(sc);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    let cancelled = false;
    void app
      .connect()
      .then(async () => {
        if (cancelled) return;
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

        const caps = app.getHostCapabilities();
        setCanTellCat(Boolean(caps?.message));
        setConnected(true);

        // Skip redundant initial fetch if ontoolresult already delivered state during connect()
        if (!hydratedRef.current) {
          try {
            const res = await app.callServerTool({
              name: 'app_get_state',
              arguments: { conversationId: conversationIdRef.current },
            });
            if (!cancelled && res.structuredContent) {
              applySnapshot(res.structuredContent as unknown as AppStateSnapshot, true);
            }
          } catch {
            // Polling will retry.
          }
        }
      })
      .catch(() => {
        // Standalone preview outside MCP host.
      });

    return () => {
      cancelled = true;
    };
  }, [applySnapshot]);

  // Auto-load diff when switching to Review tab or active pod changes
  useEffect(() => {
    if (tab === 'review' && activeRun?.id && connected) {
      void loadDiff(activeRun.id);
    }
  }, [tab, activeRun?.id, activeRun?.status, connected, loadDiff]);

  // Live clock for ticking elapsed timer while running
  useEffect(() => {
    if (activeRun?.status !== 'running') return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeRun?.status]);

  // Incremental polling loop
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      const app = appRef.current;
      if (!app || cancelled) return;

      const currentRunId = activeRunIdRef.current;
      try {
        if (currentRunId) {
          const res = await app.callServerTool({
            name: 'app_poll_run',
            arguments: { runId: currentRunId, afterSeq: lastSeqRef.current },
          });
          if (!cancelled && res.structuredContent) {
            const poll = res.structuredContent as unknown as PollResponse;
            if (poll.run) {
              lastSeqRef.current = poll.lastSeq;
              setRuns(poll.runs);
              setActiveRun((prev) => mergePollIntoRun(prev, poll));
            }
          }
        } else {
          const res = await app.callServerTool({
            name: 'app_get_state',
            arguments: { conversationId: conversationIdRef.current },
          });
          if (!cancelled && res.structuredContent) {
            applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
          }
        }
      } catch {
        // Keep polling resilient across transient host reconnects.
      }

      if (!cancelled) {
        const delay = activeRun?.status === 'running' ? 400 : 2000;
        timer = setTimeout(() => void tick(), delay);
      }
    };

    const initialDelay = activeRun?.status === 'running' ? 400 : 2000;
    timer = setTimeout(() => void tick(), initialDelay);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [connected, activeRun?.status, activeRun?.id, applySnapshot]);

  // Auto-scroll timeline when pinned to bottom
  useEffect(() => {
    if (tab === 'review') return;
    const el = bodyRef.current;
    if (el && pinnedToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowScrollBtn(false);
    } else if (el && activeRun?.status === 'running') {
      setShowScrollBtn(true);
    }
  }, [activeRun?.lastSeq, activeRun?.turns.length, activeRun?.status, tab]);

  const handleScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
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
    const app = appRef.current;
    if (!app) return;
    setRefreshing(true);
    try {
      const res = await app.callServerTool({
        name: 'app_get_state',
        arguments: {
          conversationId: conversationIdRef.current,
          activeRunId: activeRunIdRef.current ?? undefined,
          forceScan: true,
        },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot, true);
      }
      if (tab === 'review' && activeRunIdRef.current) {
        await loadDiff(activeRunIdRef.current);
      }
      showToast('Synced pods & background Codex sessions');
    } catch (err) {
      showToast(`Refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSelectRun = async (runId: string) => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await app.callServerTool({
        name: 'app_get_state',
        arguments: { conversationId: conversationIdRef.current, activeRunId: runId },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot, true);
        setDiffData(null);
        pinnedToBottomRef.current = true;
      }
    } catch (err) {
      showToast(`Failed to switch pod: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleLoadEarlierTurns = async () => {
    if (!fullHistoryLoaded && activeRun?.id && appRef.current) {
      try {
        const res = await appRef.current.callServerTool({
          name: 'app_get_state',
          arguments: { conversationId: conversationIdRef.current, activeRunId: activeRun.id },
        });
        if (res.structuredContent) {
          applySnapshot(res.structuredContent as unknown as AppStateSnapshot, true);
        }
      } catch {
        // Fall through to reveal already-loaded turns.
      }
    }
    setVisibleTurnCount((c) => c + VISIBLE_TURNS_STEP);
  };

  const handleCreatePod = async (params: {
    title: string;
    prompt: string;
    cwd: string;
    sandbox: SandboxMode;
    worktree: boolean;
  }) => {
    const app = appRef.current;
    if (!app) return;
    setCreatingPod(true);
    try {
      const res = await app.callServerTool({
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

  const handleStop = async () => {
    const app = appRef.current;
    if (!app || !activeRun) return;
    try {
      const res = await app.callServerTool({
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
    const app = appRef.current;
    if (!app) return;
    setSending(true);
    try {
      const prefix = activeRun
        ? `[Cat Ride Dragon · "${activeRun.title}" (${activeRun.id})]\n`
        : '[Cat Ride Dragon]\n';
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: `${prefix}${message}` }],
      });
      showToast('Sent guidance to Gemini (Cat)');
    } catch (err) {
      showToast(`Could not message Cat: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  };

  const handleSendDragon = async (message: string, mode: QueueMode) => {
    const app = appRef.current;
    if (!app || !activeRun) return;
    setSending(true);
    try {
      const res = await app.callServerTool({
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
      const app = appRef.current;
      if (!app) return;
      try {
        const result = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri: toFileUri(file.path) },
          } as unknown as Parameters<McpApp['request']>[0],
          TogglePaneResultSchema,
        );
        if (result.isError) {
          showToast(`File: ${file.path}`);
        }
      } catch {
        showToast(`File: ${file.path}`);
      }
    },
    [showToast],
  );

  const handleOpenLink = useCallback(
    (url: string) => {
      const app = appRef.current;
      if (app?.getHostCapabilities()?.openLinks) {
        void app.openLink({ url }).catch(() => showToast(url));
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
    if (diffData && diffData.runId === activeRun?.id) {
      return diffData.files.length;
    }
    if (!activeRun) return 0;
    const paths = new Set<string>();
    for (const turn of activeRun.turns) {
      for (const f of turn.filesTouched) paths.add(f.path);
    }
    return paths.size;
  }, [activeRun, diffData]);

  const totalTokens = useMemo(() => {
    if (!activeRun) return 0;
    let sum = 0;
    for (const turn of activeRun.turns) {
      sum += (turn.tokenUsage?.inputTokens ?? 0) + (turn.tokenUsage?.outputTokens ?? 0);
    }
    return sum;
  }, [activeRun]);

  const activeRunningTurn = activeRun?.turns.find((t) => t.status === 'running');
  const livePhase = useMemo(() => {
    if (!activeRunningTurn) return '';
    const last = activeRunningTurn.events[activeRunningTurn.events.length - 1];
    if (!last) return 'Working…';
    if (last.kind === 'command' && last.command) return `$ ${last.command}`;
    return last.summary;
  }, [activeRunningTurn]);

  const isExternal = activeRun?.source === 'external';
  const livePodCount = runs.filter((r) => r.status === 'running').length;

  return (
    <div className="crd-shell">
      <header className="crd-header">
        {/* Top Row: Orca-style Pod Rail + Jump Palette + New Pod */}
        <div className="crd-pod-bar">
          <div className="crd-brand" title="Cat Ride Dragon — Agent Orchestrator">
            <BrandIcon className="crd-brand-icon" />
          </div>

          <div className="crd-pod-strip" role="tablist" aria-label="Agent pods">
            {runs.length === 0 ? (
              <span className="crd-brand-title">Cat Ride Dragon</span>
            ) : (
              runs.slice(0, 8).map((r) => {
                const isActive = r.id === activeRun?.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`crd-pod-tab ${isActive ? 'active' : ''}`}
                    title={`${r.title}${r.gitBranch ? ` (${r.gitBranch})` : ''} · ${r.cwd}`}
                    onClick={() => void handleSelectRun(r.id)}
                  >
                    <span className={`crd-pod-dot ${r.status}`} />
                    {r.source === 'external' && <RadarIcon className="crd-pod-bg-icon" />}
                    <span className="crd-pod-tab-label">{r.title}</span>
                  </button>
                );
              })
            )}
          </div>

          <div className="crd-bar-actions">
            <button
              type="button"
              className="crd-kbd-btn"
              title="Jump to pod or action (Ctrl+K / ⌘K)"
              onClick={() => setPaletteOpen(true)}
            >
              <SearchIcon />
              <span>⌘K</span>
            </button>
            <button
              type="button"
              className="crd-icon-btn"
              title="Launch new parallel Codex pod"
              onClick={() => setNewPodOpen(true)}
            >
              <PlusIcon />
            </button>
            <button
              type="button"
              className={`crd-icon-btn ${refreshing ? 'spinning' : ''}`}
              title="Rescan managed & background Codex sessions"
              onClick={() => void handleRefresh()}
            >
              <RefreshIcon className="crd-icon-xs" />
            </button>
          </div>
        </div>

        {/* Active Pod Metadata & Orca Workspace Tabs */}
        {activeRun && (
          <>
            <div className="crd-meta-row">
              <div className="crd-meta-left">
                <span className={`crd-status-pill ${activeRun.status}`}>
                  <span className={`crd-dot ${activeRun.status === 'running' ? 'pulse' : ''}`} />
                  <span>
                    {activeRun.status === 'running'
                      ? formatElapsed(activeRunningTurn?.startedAt, nowMs) || 'Live'
                      : activeRun.status}
                  </span>
                </span>
                {activeRun.gitBranch && (
                  <span className="crd-branch-chip" title={`Branch: ${activeRun.gitBranch}`}>
                    <BranchIcon />
                    <span>{activeRun.gitBranch}</span>
                  </span>
                )}
                {activeRun.worktree && <span className="crd-meta-chip">worktree</span>}
                {isExternal && <span className="crd-source-chip external">BG</span>}
                {activeRun.model && <span className="crd-meta-chip">{activeRun.model}</span>}
                <span className="crd-cwd" title={activeRun.cwd}>
                  {formatShortCwd(activeRun.cwd)}
                </span>
              </div>

              <div className="crd-meta-right">
                {activeRun.sessionId && (
                  <button
                    type="button"
                    className="crd-session-chip"
                    title={`Copy session ID: ${activeRun.sessionId}`}
                    onClick={() => handleCopyText(activeRun.sessionId!, 'Session ID')}
                  >
                    {activeRun.sessionId.slice(0, 8)}
                  </button>
                )}
                {totalTokens > 0 && (
                  <span className="crd-tokens">{(totalTokens / 1000).toFixed(1)}k</span>
                )}
              </div>
            </div>

            <div className="crd-toolbar">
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
                      title="Unfold or fold thinking & intermediate updates (folded by default to preserve the final answer)"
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
                      title="Unfold or fold command & file execution traces (folded by default)"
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
                      title="Fold or unfold all prompts and replies"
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
          </>
        )}
      </header>

      {/* Live Shimmer Bar */}
      {activeRun?.status === 'running' && (
        <div className="crd-live-bar">
          <div className="crd-live-shimmer" />
          <span className="crd-dot pulse crd-live-dot" />
          <span className="crd-live-text" title={livePhase}>
            {livePhase || 'Codex is working…'}
          </span>
          {livePodCount > 1 && <span className="crd-live-multi">{livePodCount} live pods</span>}
        </div>
      )}

      {/* Subtle Background Session Notice */}
      {isExternal && (
        <div className="crd-external-banner">
          <RadarIcon className="crd-icon-xs" />
          <span>
            Streaming from <code>~/.codex/sessions/</code> · Use <strong>Tell Dragon</strong> to resume directly.
          </span>
        </div>
      )}

      {/* Main Workspace Area */}
      <main className="crd-body" ref={bodyRef} onScroll={handleScroll}>
        {!activeRun ? (
          <div className="crd-empty">
            <BrandIcon className="crd-empty-icon" />
            <h3>Cat Ride Dragon</h3>
            <p>
              Orchestrate parallel Codex pods with live rendered dialogue, activity tracing, and
              inline diff review.
            </p>
            <div className="crd-empty-actions">
              <button type="button" className="crd-btn-primary" onClick={() => setNewPodOpen(true)}>
                <PlusIcon />
                <span>Launch Codex Pod</span>
              </button>
              <button type="button" className="crd-btn-ghost" onClick={() => void handleRefresh()}>
                <RefreshIcon className="crd-icon-xs" />
                <span>Scan ~/.codex</span>
              </button>
            </div>
          </div>
        ) : tab === 'review' ? (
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
        ) : tab === 'activity' ? (
          <ActivityStream
            run={activeRun}
            onOpenLink={handleOpenLink}
            onCopyText={handleCopyText}
          />
        ) : (
          <div className="crd-timeline">
            {(() => {
              const activeSummary = runs.find((r) => r.id === activeRun.id);
              const totalKnownTurns = Math.max(activeRun.turns.length, activeSummary?.turnCount ?? 0);
              const startIdx = Math.max(0, activeRun.turns.length - visibleTurnCount);
              const visibleTurns = activeRun.turns.slice(startIdx);
              const hiddenCount = totalKnownTurns - visibleTurns.length;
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

      <JumpPalette
        open={paletteOpen}
        runs={runs}
        activeRunId={activeRun?.id}
        onClose={() => setPaletteOpen(false)}
        onSelectRun={(id) => void handleSelectRun(id)}
        onNewPod={() => setNewPodOpen(true)}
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

      {toast && <div className="crd-toast">{toast}</div>}
    </div>
  );
};
