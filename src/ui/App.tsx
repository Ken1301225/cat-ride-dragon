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
  if (parts.length <= 3) return cwd;
  return `…/${parts.slice(-3).join('/')}`;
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
  const [toast, setToast] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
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

        // Fetch initial state in case view opened without a fresh tool result
        try {
          const res = await app.callServerTool({
            name: 'app_get_state',
            arguments: { conversationId: conversationIdRef.current },
          });
          if (!cancelled && res.structuredContent) {
            applySnapshot(res.structuredContent as unknown as AppStateSnapshot);
          }
        } catch {
          // Ignore initial fetch errors; polling will retry.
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
        const delay = activeRun?.status === 'running' ? 400 : 2500;
        timer = setTimeout(() => void tick(), delay);
      }
    };

    const initialDelay = activeRun?.status === 'running' ? 400 : 2500;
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
    }
  }, [activeRun?.lastSeq, activeRun?.turns.length, filter]);

  const handleScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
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
      const prefix = activeRun ? `[Cat Ride Dragon · "${activeRun.title}" (${activeRun.id})]\n` : '[Cat Ride Dragon]\n';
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

  return (
    <div className="crd-shell">
      <header className="crd-header">
        <div className="crd-header-top">
          <div className="crd-brand">
            <svg className="crd-brand-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 17C5.5 11.5 9.5 8 15.5 7.5C17.8 7.3 19.5 8.5 20.5 10.2C18.4 10.1 17 11 16.5 12.6C18.3 13 19.8 14.3 20.5 16.2C17.5 16.5 14.8 17.8 12.6 19.5C9.5 19.2 6.5 18.4 4 17Z"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
              <path
                d="M9 11.5L9.5 6.8L12 8.8L14.5 6.8L15 11.5"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>Cat Ride Dragon</span>
          </div>

          {runs.length > 0 && (
            <select
              className="crd-run-select"
              aria-label="Select run"
              value={activeRun?.id ?? ''}
              onChange={(e) => void handleSelectRun(e.target.value)}
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.status === 'running' ? '● ' : ''}
                  {r.title} ({r.turnCount}t)
                </option>
              ))}
            </select>
          )}

          {activeRun && (
            <span className={`crd-status-pill ${activeRun.status}`}>
              <span className={`crd-dot ${activeRun.status === 'running' ? 'pulse' : ''}`} />
              <span>
                {activeRun.status === 'running'
                  ? `Running ${formatElapsed(activeRunningTurn?.startedAt, nowMs)}`
                  : activeRun.status}
              </span>
            </span>
          )}
        </div>

        {activeRun && (
          <>
            <div className="crd-meta-row">
              <div className="crd-meta-left">
                <span>{activeRun.executor}</span>
                <span>·</span>
                <span>{activeRun.sandbox}</span>
                <span>·</span>
                <span className="crd-cwd" title={activeRun.cwd}>
                  {formatShortCwd(activeRun.cwd)}
                </span>
              </div>
              {totalTokens > 0 && (
                <span className="crd-tokens">{(totalTokens / 1000).toFixed(1)}k tok</span>
              )}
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

              {activeRun.status === 'running' && (
                <button type="button" className="crd-stop-btn" onClick={() => void handleStop()}>
                  ■ Stop
                </button>
              )}
            </div>
          </>
        )}
      </header>

      <main className="crd-body" ref={bodyRef} onScroll={handleScroll}>
        {!activeRun ? (
          <div className="crd-empty">
            <h3>Ready to ride</h3>
            <p>
              Ask Gemini (Cat) to delegate a coding task to Codex (Dragon). Live reasoning,
              commands, file edits, and Cat ↔ Dragon messages will stream here automatically.
            </p>
            <p>
              Example: <code>&quot;Have Codex refactor auth.ts and run tests&quot;</code>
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
                    <span className={`crd-file-action ${file.action}`}>{file.action}</span>
                    <span>Turn {turnIndex}</span>
                  </span>
                </button>
              ))}
            </div>
          )
        ) : (
          activeRun.turns.map((turn) => (
            <TurnCard
              key={turn.id}
              turn={turn}
              commsOnly={filter === 'comms'}
              nowMs={nowMs}
              onOpenFile={(file) => void handleOpenFile(file)}
            />
          ))
        )}
      </main>

      <Composer
        hasActiveRun={Boolean(activeRun)}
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
