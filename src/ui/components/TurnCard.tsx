import React, { useMemo, useState } from 'react';
import type { FileTouch, TraceEvent, Turn } from '../../shared/types.js';
import {
  AlertIcon,
  CatIcon,
  CopyIcon,
  DragonIcon,
  FileIcon,
  RadarIcon,
  SparkleIcon,
  TerminalIcon,
} from './Icons.js';
import { DiffView, MarkdownText } from './MarkdownText.js';

interface TurnCardProps {
  turn: Turn;
  commsOnly: boolean;
  nowMs: number;
  onOpenFile: (file: FileTouch) => void;
  onCopyText: (text: string, label: string) => void;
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

export const TurnCard: React.FC<TurnCardProps> = ({
  turn,
  commsOnly,
  nowMs,
  onOpenFile,
  onCopyText,
}) => {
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

  const senderLabel =
    turn.sender === 'cat'
      ? 'Cat → Dragon'
      : turn.sender === 'user'
        ? 'You → Dragon'
        : 'Background → Dragon';

  const replyTarget =
    turn.sender === 'cat' ? 'Cat' : turn.sender === 'user' ? 'You' : 'Session';

  return (
    <article className={`crd-turn sender-${turn.sender} ${isRunning ? 'is-live' : ''}`}>
      <div className="crd-turn-head">
        <div className="crd-turn-who">
          <span className={`crd-sender-tag ${turn.sender}`}>
            {turn.sender === 'cat' ? (
              <CatIcon className="crd-icon-xs" />
            ) : turn.sender === 'external' ? (
              <RadarIcon className="crd-icon-xs" />
            ) : (
              <DragonIcon className="crd-icon-xs" />
            )}
            <span>{senderLabel}</span>
          </span>
          <span className="crd-turn-num">#{turn.index}</span>
        </div>
        <div className="crd-turn-meta">
          {turn.startedAt && <span className="crd-duration">{formatDuration(durationMs)}</span>}
          <span className={`crd-turn-status ${turn.status}`}>
            {turn.status === 'running' && <span className="crd-spinner" aria-hidden="true" />}
            {turn.status === 'running'
              ? 'Live'
              : turn.status === 'completed'
                ? 'Done'
                : turn.status === 'queued'
                  ? 'Queued'
                  : turn.status === 'interrupted'
                    ? 'Stopped'
                    : 'Failed'}
          </span>
        </div>
      </div>

      <div className="crd-prompt">
        <MarkdownText text={turn.prompt} />
      </div>

      {!commsOnly && traceItems.length > 0 && (
        <div className="crd-trace-wrap">
          <button
            type="button"
            className="crd-trace-toggle"
            onClick={() => setManualFold(traceExpanded)}
          >
            <span className="crd-trace-toggle-left">
              <span className="crd-caret">{traceExpanded ? '▾' : '▸'}</span>
              <span className="crd-trace-title">{isRunning ? 'Live Trace' : 'Execution Trace'}</span>
              <span className="crd-trace-summary-pills">{summaryParts.join(' · ')}</span>
            </span>
            <span className="crd-trace-action">{traceExpanded ? 'Collapse' : 'Expand'}</span>
          </button>

          {traceExpanded && (
            <div className="crd-trace-list">
              {traceItems.map((evt) => {
                const isCmd = evt.kind === 'command';
                const isFileChange = evt.kind === 'file_change';
                const hasDetail = Boolean(evt.detail && evt.detail.trim().length > 0);
                const detailOpen = Boolean(expandedOutputs[evt.seq]);
                const lineCount = hasDetail ? evt.detail!.split(/\r?\n/).length : 0;

                return (
                  <div key={evt.seq} className={`crd-trace-item kind-${evt.kind}`}>
                    <div className="crd-trace-row">
                      <span className={`crd-trace-icon kind-${evt.kind}`}>
                        {evt.kind === 'command' ? (
                          <TerminalIcon />
                        ) : evt.kind === 'reasoning' ? (
                          <SparkleIcon />
                        ) : evt.kind === 'file_change' ? (
                          <FileIcon />
                        ) : evt.kind === 'error' ? (
                          <AlertIcon />
                        ) : (
                          <span className="crd-bullet">•</span>
                        )}
                      </span>
                      <span className={`crd-trace-summary ${isCmd ? 'crd-trace-cmd' : ''}`}>
                        {isCmd ? (
                          evt.command || evt.summary
                        ) : evt.kind === 'reasoning' ? (
                          <MarkdownText text={evt.summary} className="crd-md-compact" />
                        ) : (
                          evt.summary
                        )}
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
                                ? '✓ 0'
                                : `✕ ${evt.exitCode}`
                              : evt.status ?? 'done'}
                        </span>
                      )}
                    </div>

                    {hasDetail &&
                      (isCmd || isFileChange || evt.kind === 'error' || evt.kind === 'raw' || evt.detail!.length > 140) && (
                        <div className="crd-detail-block">
                          <div className="crd-detail-bar">
                            <button
                              type="button"
                              className="crd-output-btn"
                              onClick={() => toggleOutput(evt.seq)}
                            >
                              {detailOpen
                                ? `▾ Hide ${isFileChange ? 'diff' : isCmd ? 'output' : 'details'}`
                                : `▸ View ${isFileChange ? 'diff' : isCmd ? 'output' : 'details'} (${lineCount} lines)`}
                            </button>
                            {detailOpen && (
                              <button
                                type="button"
                                className="crd-copy-mini"
                                title="Copy to clipboard"
                                onClick={() => onCopyText(evt.detail!, isFileChange ? 'Diff' : 'Output')}
                              >
                                <CopyIcon />
                                <span>Copy</span>
                              </button>
                            )}
                          </div>
                          {detailOpen &&
                            (isFileChange ? (
                              <DiffView diff={evt.detail!} />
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
      )}

      {turn.finalReply && (
        <div className="crd-reply">
          <div className="crd-reply-head">
            <span className="crd-reply-label">
              <DragonIcon className="crd-icon-xs" />
              <span>Dragon → {replyTarget}</span>
            </span>
            <button
              type="button"
              className="crd-copy-mini"
              title="Copy reply"
              onClick={() => onCopyText(turn.finalReply!, 'Dragon reply')}
            >
              <CopyIcon />
            </button>
          </div>
          <div className="crd-reply-body">
            <MarkdownText text={turn.finalReply} />
          </div>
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
              <span className="crd-file-name">{file.displayPath}</span>
              {(file.additions !== undefined || file.deletions !== undefined) && (
                <span className="crd-diff-nums">
                  {file.additions ? <span className="add">+{file.additions}</span> : null}
                  {file.deletions ? <span className="del">-{file.deletions}</span> : null}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </article>
  );
};
