import React, { useMemo, useState } from 'react';
import type { Run, TraceEvent } from '../../shared/types.js';
import { AlertIcon, CopyIcon, FileIcon, SparkleIcon, TerminalIcon } from './Icons.js';
import { DiffView, MarkdownText } from './MarkdownText.js';

interface ActivityStreamProps {
  run: Run;
  onOpenLink: (url: string) => void;
  onCopyText: (text: string, label: string) => void;
  onLoadEventDetail?: (seq: number) => void;
}

interface FlatActivityRow {
  turnIndex: number;
  event: TraceEvent;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export const ActivityStream: React.FC<ActivityStreamProps> = ({
  run,
  onOpenLink,
  onCopyText,
  onLoadEventDetail,
}) => {
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [kindFilter, setKindFilter] = useState<'all' | 'command' | 'reasoning' | 'file_change'>('all');

  const rows = useMemo<FlatActivityRow[]>(() => {
    const out: FlatActivityRow[] = [];
    for (const turn of run.turns) {
      const dedupByItem = new Map<string, number>();
      for (const evt of turn.events) {
        if (evt.kind === 'agent_message') continue;
        if (evt.itemId) {
          const idx = dedupByItem.get(evt.itemId);
          if (idx !== undefined) {
            out[idx] = { turnIndex: turn.index, event: evt };
            continue;
          }
          dedupByItem.set(evt.itemId, out.length);
        }
        out.push({ turnIndex: turn.index, event: evt });
      }
    }
    if (kindFilter === 'all') return out;
    return out.filter((r) => r.event.kind === kindFilter);
  }, [run.turns, kindFilter]);

  return (
    <div className="crd-activity-view">
      <div className="crd-activity-filters">
        {(['all', 'command', 'reasoning', 'file_change'] as const).map((k) => (
          <button
            key={k}
            type="button"
            className={`crd-chip-btn ${kindFilter === k ? 'active' : ''}`}
            onClick={() => setKindFilter(k)}
          >
            {k === 'all'
              ? 'All events'
              : k === 'command'
                ? 'Commands'
                : k === 'reasoning'
                  ? 'Thoughts'
                  : 'File edits'}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="crd-empty">
          <p>No matching execution events recorded yet.</p>
        </div>
      ) : (
        <div className="crd-trace-list crd-activity-list">
          {rows.map(({ turnIndex, event: evt }) => {
            const isCmd = evt.kind === 'command';
            const isFile = evt.kind === 'file_change';
            const hasDetail = Boolean((evt.detail && evt.detail.trim()) || evt.hasDetail);
            const isOpen = Boolean(expanded[evt.seq]);

            return (
              <div key={evt.seq} className={`crd-trace-item kind-${evt.kind}`}>
                <div className="crd-trace-row">
                  <span className={`crd-trace-icon kind-${evt.kind}`}>
                    {isCmd ? (
                      <TerminalIcon />
                    ) : evt.kind === 'reasoning' ? (
                      <SparkleIcon />
                    ) : isFile ? (
                      <FileIcon />
                    ) : evt.kind === 'error' ? (
                      <AlertIcon />
                    ) : (
                      <span className="crd-bullet">•</span>
                    )}
                  </span>
                  <div className={`crd-trace-summary ${isCmd ? 'crd-trace-cmd' : ''}`}>
                    {isCmd ? (
                      evt.command || evt.summary
                    ) : evt.kind === 'reasoning' ? (
                      <MarkdownText text={evt.summary} className="crd-md-compact" onOpenLink={onOpenLink} />
                    ) : (
                      evt.summary
                    )}
                  </div>
                  <span className="crd-activity-meta">
                    <span>#{turnIndex}</span>
                    <span>{formatTime(evt.ts)}</span>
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
                          ? evt.exitCode === 0
                            ? '0'
                            : `exit ${evt.exitCode}`
                          : 'done'}
                    </span>
                  )}
                </div>

                {hasDetail && (
                  <div className="crd-detail-block">
                    <div className="crd-detail-bar">
                      <button
                        type="button"
                        className="crd-output-btn"
                        onClick={() => {
                          const willOpen = !isOpen;
                          setExpanded((p) => ({ ...p, [evt.seq]: willOpen }));
                          if (willOpen && evt.hasDetail && !evt.detail && onLoadEventDetail) {
                            onLoadEventDetail(evt.seq);
                          }
                        }}
                      >
                        {isOpen ? '▾ Hide output' : '▸ View output'}
                      </button>
                      {isOpen && evt.detail && (
                        <button
                          type="button"
                          className="crd-copy-mini"
                          onClick={() => onCopyText(evt.detail!, 'Output')}
                        >
                          <CopyIcon />
                          <span>Copy</span>
                        </button>
                      )}
                    </div>
                    {isOpen &&
                      (!evt.detail ? (
                        <div className="step-wait">Loading output…</div>
                      ) : isFile ? (
                        <DiffView diff={evt.detail} />
                      ) : (
                        <pre className="crd-pre">{evt.detail}</pre>
                      ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
