import React, { useMemo, useState } from 'react';
import type { FileTouch, TraceEvent, Turn } from '../../shared/types.js';

interface TurnCardProps {
  turn: Turn;
  commsOnly: boolean;
  nowMs: number;
  onOpenFile: (file: FileTouch) => void;
}

function formatDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function consolidateEvents(events: TraceEvent[]): TraceEvent[] {
  const out: TraceEvent[] = [];
  const byItemId = new Map<string, number>();

  for (const evt of events) {
    // Skip redundant agent_message from trace once rendered in Dragon Reply block
    if (evt.kind === 'agent_message' && evt.status === 'completed') {
      continue;
    }
    if (evt.itemId) {
      const existingIdx = byItemId.get(evt.itemId);
      if (existingIdx !== undefined) {
        out[existingIdx] = evt;
        continue;
      }
      byItemId.set(evt.itemId, out.length);
    }
    out.push(evt);
  }
  return out;
}

export const TurnCard: React.FC<TurnCardProps> = ({ turn, commsOnly, nowMs, onOpenFile }) => {
  const [manualFold, setManualFold] = useState<boolean | null>(null);
  const [expandedOutputs, setExpandedOutputs] = useState<Record<number, boolean>>({});

  const traceItems = useMemo(() => consolidateEvents(turn.events), [turn.events]);

  const isRunning = turn.status === 'running';
  const traceExpanded = manualFold !== null ? !manualFold : isRunning;

  const stats = useMemo(() => {
    let thoughts = 0;
    let commands = 0;
    let errors = 0;
    for (const item of traceItems) {
      if (item.kind === 'reasoning') thoughts += 1;
      else if (item.kind === 'command') commands += 1;
      else if (item.kind === 'error') errors += 1;
    }
    return { thoughts, commands, errors, files: turn.filesTouched.length };
  }, [traceItems, turn.filesTouched.length]);

  const durationMs = turn.startedAt
    ? (turn.endedAt ? Date.parse(turn.endedAt) : nowMs) - Date.parse(turn.startedAt)
    : 0;

  const summaryParts: string[] = [];
  if (stats.thoughts > 0) summaryParts.push(`${stats.thoughts} thought${stats.thoughts === 1 ? '' : 's'}`);
  if (stats.commands > 0) summaryParts.push(`${stats.commands} cmd${stats.commands === 1 ? '' : 's'}`);
  if (stats.files > 0) summaryParts.push(`${stats.files} file${stats.files === 1 ? '' : 's'}`);
  if (stats.errors > 0) summaryParts.push(`${stats.errors} warn/err`);
  if (summaryParts.length === 0) summaryParts.push(`${traceItems.length} event${traceItems.length === 1 ? '' : 's'}`);

  const toggleOutput = (seq: number) => {
    setExpandedOutputs((prev) => ({ ...prev, [seq]: !prev[seq] }));
  };

  return (
    <article className={`crd-turn sender-${turn.sender}`}>
      <div className="crd-turn-head">
        <div className="crd-turn-who">
          <span className={`crd-sender-tag ${turn.sender}`}>
            {turn.sender === 'cat' ? 'Cat → Dragon' : 'You → Dragon'}
          </span>
          <span>Turn {turn.index}</span>
        </div>
        <div className="crd-turn-meta">
          {turn.startedAt && <span>{formatDuration(durationMs)}</span>}
          <span className={`crd-turn-status ${turn.status}`}>
            {turn.status === 'running'
              ? '● live'
              : turn.status === 'completed'
                ? '✓ done'
                : turn.status === 'queued'
                  ? '◷ queued'
                  : turn.status === 'interrupted'
                    ? '■ stopped'
                    : '✕ failed'}
          </span>
        </div>
      </div>

      <div className="crd-prompt">{turn.prompt}</div>

      {!commsOnly && traceItems.length > 0 && (
        <div className="crd-trace-wrap">
          <button
            type="button"
            className="crd-trace-toggle"
            onClick={() => setManualFold(traceExpanded)}
          >
            <span>
              {traceExpanded ? '▾' : '▸'} {isRunning ? 'Live Trace' : 'Trace'}: {summaryParts.join(' · ')}
            </span>
            <span>{traceExpanded ? 'Hide' : 'Show'}</span>
          </button>

          {traceExpanded && (
            <div className="crd-trace-list">
              {traceItems.map((evt) => {
                const isCmd = evt.kind === 'command';
                const hasDetail = Boolean(evt.detail && evt.detail.trim().length > 0);
                const detailOpen = Boolean(expandedOutputs[evt.seq]);
                const lineCount = hasDetail ? evt.detail!.split(/\r?\n/).length : 0;

                return (
                  <div key={evt.seq} className={`crd-trace-item kind-${evt.kind}`}>
                    <div className="crd-trace-row">
                      <span className="crd-trace-badge">
                        {evt.kind === 'command'
                          ? '$'
                          : evt.kind === 'reasoning'
                            ? '⋯'
                            : evt.kind === 'file_change'
                              ? '✎'
                              : evt.kind === 'error'
                                ? '!'
                                : evt.kind === 'usage'
                                  ? '∑'
                                  : '•'}
                      </span>
                      <span className={`crd-trace-summary ${isCmd ? 'crd-trace-cmd' : ''}`}>
                        {isCmd ? evt.command || evt.summary : evt.summary}
                      </span>
                      {isCmd && (
                        <span
                          className={`crd-exit-pill ${
                            evt.status === 'in_progress'
                              ? 'running'
                              : evt.exitCode === 0
                                ? 'ok'
                                : 'fail'
                          }`}
                        >
                          {evt.status === 'in_progress'
                            ? 'running'
                            : evt.exitCode !== undefined
                              ? `exit ${evt.exitCode}`
                              : evt.status ?? 'done'}
                        </span>
                      )}
                    </div>

                    {hasDetail && (isCmd || evt.kind === 'error' || evt.kind === 'raw' || evt.detail!.length > 140) && (
                      <>
                        <button
                          type="button"
                          className="crd-output-btn"
                          onClick={() => toggleOutput(evt.seq)}
                        >
                          {detailOpen
                            ? '▾ Hide output'
                            : `▸ Show ${isCmd ? 'output' : 'details'} (${lineCount} line${lineCount === 1 ? '' : 's'})`}
                        </button>
                        {detailOpen && <pre className="crd-pre">{evt.detail}</pre>}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {turn.finalReply && (
        <div className="crd-reply">
          <div className="crd-reply-label">Dragon → {turn.sender === 'cat' ? 'Cat' : 'You'}</div>
          <div className="crd-reply-body">{turn.finalReply}</div>
        </div>
      )}

      {turn.errorMessage && <div className="crd-error-banner">Error: {turn.errorMessage}</div>}

      {turn.filesTouched.length > 0 && (
        <div className="crd-files-strip">
          {turn.filesTouched.map((file) => (
            <button
              key={file.path}
              type="button"
              className="crd-file-pill"
              title={`Open ${file.path}`}
              onClick={() => onOpenFile(file)}
            >
              <span className={`crd-file-action ${file.action}`}>
                {file.action === 'created' ? 'A' : file.action === 'deleted' ? 'D' : 'M'}
              </span>
              <span>{file.displayPath}</span>
            </button>
          ))}
        </div>
      )}
    </article>
  );
};
