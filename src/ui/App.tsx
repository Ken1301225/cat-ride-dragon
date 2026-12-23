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
  RunSummary,
  TraceEvent,
} from '../shared/types.js';
import { Composer } from './components/Composer.js';
import { BrandIcon, RadarIcon, RefreshIcon } from './components/Icons.js';
import { TurnCard } from './components/TurnCard.js';

type ViewFilter = 'all' | 'comms' | 'files';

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

export const App: React.FC = () => {
  const appRef = useRef<McpApp | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const activeRunIdRef = useRef<string | null>(null);
  const lastSeqRef = useRef<number>(0);
  const conversationIdRef = useRef<string | undefined>(undefined);

  const [connected, setConnected] = useState(false);
  const [canTellCat, setCanTellCat] = useState(false);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [activeRun, setActiveRun] = useState<Run | null>(null);
  const [filter, setFilter] = useState<ViewFilter>('all');
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const applySnapshot = useCallback((snap: AppStateSnapshot | undefined) => {
    if (!snap) return;
    if (snap.conversationId) conversationIdRef.current = snap.conversationId;
    if (Array.isArray(snap.runs)) setRuns(snap.runs);
    if (snap.activeRun) {
      activeRunIdRef.current = snap.activeRun.id;
      lastSeqRef.current = snap.activeRun.lastSeq;
      setActiveRun(snap.activeRun);
    } else if (snap.activeRun === null) {
      activeRunIdRef.current = null;
      lastSeqRef.current = 0;
      setActiveRun(null);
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

        try {
          const res = await app.callServerTool({
            name: 'app_get_state',
            arguments: { conversationId: conversationIdRef.current },
          });
          if (!cancelled && res.structuredContent) {
            applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
          }
        } catch {
          // Polling will retry.
        }
      })
      .catch(() => {
        // Standalone preview outside MCP host.
      });

    return () => {
      cancelled = true;
    };
  }, [applySnapshot]);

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
    if (filter === 'files') return;
    const el = bodyRef.current;
    if (el && pinnedToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowScrollBtn(false);
    } else if (el && activeRun?.status === 'running') {
      setShowScrollBtn(true);
    }
  }, [activeRun?.lastSeq, activeRun?.turns.length, activeRun?.status, filter]);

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
        },
      });
      if (res.structuredContent) {
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
      }
      showToast('Synced managed & background Codex sessions');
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
        applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
        pinnedToBottomRef.current = true;
      }
    } catch (err) {
      showToast(`Failed to switch run: ${err instanceof Error ? err.message : String(err)}`);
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
      }
      pinnedToBottomRef.current = true;
    } catch (err) {
      showToast(`Could not send to Dragon: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  };

  const handleOpenFile = async (file: FileTouch) => {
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
  };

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

  const groupedRuns = useMemo(() => {
    const live = runs.filter((r) => r.status === 'running');
    const managed = runs.filter((r) => r.status !== 'running' && r.source !== 'external');
    const external = runs.filter((r) => r.status !== 'running' && r.source === 'external');
    return { live, managed, external };
  }, [runs]);

  const aggregatedFiles = useMemo(() => {
    if (!activeRun) return [] as Array<{ file: FileTouch; turnIndex: number }>;
    const byPath = new Map<string, { file: FileTouch; turnIndex: number }>();
    for (const turn of activeRun.turns) {
      for (const file of turn.filesTouched) {
        byPath.set(file.path, { file, turnIndex: turn.index });
      }
    }
    return Array.from(byPath.values());
  }, [activeRun]);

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

  return (
    <div className="crd-shell">
      <header className="crd-header">
        <div className="crd-header-top">
          <div className="crd-brand" title="Cat Ride Dragon">
            <BrandIcon className="crd-brand-icon" />
          </div>

          {runs.length > 0 ? (
            <select
              className="crd-run-select"
              aria-label="Select Codex run"
              value={activeRun?.id ?? ''}
              onChange={(e) => void handleSelectRun(e.target.value)}
            >
              {groupedRuns.live.length > 0 && (
                <optgroup label="● Live / Running">
                  {groupedRuns.live.map((r) => (
                    <option key={r.id} value={r.id}>
                      ● {r.source === 'external' ? '[BG] ' : ''}
                      {r.title} ({r.turnCount}t)
                    </option>
                  ))}
                </optgroup>
              )}
              {groupedRuns.managed.length > 0 && (
                <optgroup label="Cat ↔ Dragon (Managed)">
                  {groupedRuns.managed.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title} ({r.turnCount}t)
                    </option>
                  ))}
                </optgroup>
              )}
              {groupedRuns.external.length > 0 && (
                <optgroup label="Background Codex (~/.codex)">
                  {groupedRuns.external.map((r) => (
                    <option key={r.id} value={r.id}>
                      [BG] {r.title} ({r.turnCount}t)
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          ) : (
            <span className="crd-brand-title">Cat Ride Dragon</span>
          )}

          <button
            type="button"
            className={`crd-icon-btn ${refreshing ? 'spinning' : ''}`}
            title="Rescan managed & background Codex sessions"
            onClick={() => void handleRefresh()}
          >
            <RefreshIcon className="crd-icon-sm" />
          </button>

          {activeRun && (
            <span className={`crd-status-pill ${activeRun.status}`}>
              <span className={`crd-dot ${activeRun.status === 'running' ? 'pulse' : ''}`} />
              <span>
                {activeRun.status === 'running'
                  ? formatElapsed(activeRunningTurn?.startedAt, nowMs) || 'Live'
                  : activeRun.status}
              </span>
            </span>
          )}
        </div>

        {activeRun && (
          <>
            <div className="crd-meta-row">
              <div className="crd-meta-left">
                <span className={`crd-source-chip ${isExternal ? 'external' : 'managed'}`}>
                  {isExternal ? 'Background' : 'Managed'}
                </span>
                {activeRun.model && <span className="crd-meta-chip">{activeRun.model}</span>}
                <span className="crd-meta-chip">{activeRun.sandbox}</span>
                <span className="crd-cwd" title={activeRun.cwd}>
                  {formatShortCwd(activeRun.cwd)}
                </span>
              </div>
              <div className="crd-meta-right">
                {activeRun.sessionId && (
                  <button
                    type="button"
                    className="crd-session-chip"
                    title={`Click to copy session ID: ${activeRun.sessionId}`}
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
              <div className="crd-filters" role="tablist" aria-label="View filter">
                <button
                  type="button"
                  className={`crd-filter-btn ${filter === 'all' ? 'active' : ''}`}
                  onClick={() => setFilter('all')}
                >
                  All
                </button>
                <button
                  type="button"
                  className={`crd-filter-btn ${filter === 'comms' ? 'active' : ''}`}
                  onClick={() => setFilter('comms')}
                >
                  Comms
                </button>
                <button
                  type="button"
                  className={`crd-filter-btn ${filter === 'files' ? 'active' : ''}`}
                  onClick={() => setFilter('files')}
                >
                  Files ({aggregatedFiles.length})
                </button>
              </div>

              {activeRun.status === 'running' && !isExternal && (
                <button type="button" className="crd-stop-btn" onClick={() => void handleStop()}>
                  ■ Stop
                </button>
              )}
            </div>
          </>
        )}
      </header>

      {activeRun?.status === 'running' && (
        <div className="crd-live-bar">
          <div className="crd-live-shimmer" />
          <span className="crd-dot pulse crd-live-dot" />
          <span className="crd-live-text" title={livePhase}>
            {livePhase || 'Codex is working…'}
          </span>
        </div>
      )}

      {isExternal && (
        <div className="crd-external-banner">
          <RadarIcon className="crd-icon-xs" />
          <span>
            Live from <code>~/.codex/sessions/</code> — use <strong>Tell Dragon</strong> to resume &amp; steer directly.
          </span>
        </div>
      )}

      <main className="crd-body" ref={bodyRef} onScroll={handleScroll}>
        {!activeRun ? (
          <div className="crd-empty">
            <BrandIcon className="crd-empty-icon" />
            <h3>Ready to ride</h3>
            <p>
              Ask Gemini (Cat) to delegate a task to Codex (Dragon), or click{' '}
              <strong>Refresh</strong> to load any background session from{' '}
              <code>~/.codex/sessions/</code>.
            </p>
            <p>
              Try: <code>&quot;Have Codex refactor auth.ts and run tests&quot;</code>
            </p>
          </div>
        ) : filter === 'files' ? (
          aggregatedFiles.length === 0 ? (
            <div className="crd-empty">
              <p>No file edits recorded in this run yet.</p>
            </div>
          ) : (
            <div className="crd-files-list">
              {aggregatedFiles.map(({ file, turnIndex }) => (
                <button
                  key={file.path}
                  type="button"
                  className="crd-file-row"
                  onClick={() => void handleOpenFile(file)}
                >
                  <span className="crd-file-row-path">{file.displayPath}</span>
                  <span className="crd-file-row-meta">
                    {(file.additions !== undefined || file.deletions !== undefined) && (
                      <span className="crd-diff-nums">
                        {file.additions ? <span className="add">+{file.additions}</span> : null}
                        {file.deletions ? <span className="del">-{file.deletions}</span> : null}
                      </span>
                    )}
                    <span className={`crd-file-action ${file.action}`}>{file.action}</span>
                    <span>#{turnIndex}</span>
                  </span>
                </button>
              ))}
            </div>
          )
        ) : (
          <div className="crd-timeline">
            {activeRun.turns.map((turn) => (
              <TurnCard
                key={turn.id}
                turn={turn}
                commsOnly={filter === 'comms'}
                nowMs={nowMs}
                onOpenFile={(file) => void handleOpenFile(file)}
                onCopyText={handleCopyText}
              />
            ))}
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

      {toast && <div className="crd-toast">{toast}</div>}
    </div>
  );
};
