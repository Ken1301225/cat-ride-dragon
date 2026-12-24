import React, { useEffect, useMemo, useState } from 'react';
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

export type MessageFoldMode = 'expanded' | 'clamped' | 'folded';

export interface BulkFoldSignal {
  mode: 'folded' | 'expanded';
  version: number;
}

export interface DrawerToggleSignal {
  expanded: boolean;
  version: number;
}

interface TurnCardProps {
  turn: Turn;
  isLatest: boolean;
  defaultExpandThinking?: boolean;
  defaultExpandExec?: boolean;
  thinkingSignal?: DrawerToggleSignal | null;
  execSignal?: DrawerToggleSignal | null;
  bulkFold?: BulkFoldSignal | null;
  nowMs: number;
  onOpenFile: (file: FileTouch) => void;
  onOpenLink: (url: string) => void;
  onCopyText: (text: string, label: string) => void;
}

function formatDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function countLines(text: string): number {
  return text.trim().split(/\r?\n/).length;
}

export function isLongMessage(text: string): boolean {
  return text.length > 480 || countLines(text) > 10;
}

function previewLine(text: string, maxLen = 110): string {
  const first =
    text
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  const cleaned = first.replace(/^[#>*\-\s]+/, '');
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function splitTurnEvents(turn: Turn): {
  thinkingItems: TraceEvent[];
  execItems: TraceEvent[];
} {
  const thinkingItems: TraceEvent[] = [];
  const execItems: TraceEvent[] = [];
  const execByItemId = new Map<string, number>();
  const thinkByItemId = new Map<string, number>();
  const finalBody = (turn.finalReply ?? '').trim();

  for (const evt of turn.events) {
    if (evt.kind === 'agent_message') {
      const body = (evt.detail ?? evt.summary ?? '').trim();
      // Keep only intermediate progress commentary in Thinking; finalReply renders as Final Answer
      if (body && body !== finalBody) {
        if (!thinkingItems.some((c) => c.kind === 'agent_message' && (c.detail ?? c.summary).trim() === body)) {
          thinkingItems.push(evt);
        }
      }
      continue;
    }

    if (evt.kind === 'reasoning') {
      if (evt.itemId) {
        const existing = thinkByItemId.get(evt.itemId);
        if (existing !== undefined) {
          thinkingItems[existing] = evt;
          continue;
        }
        thinkByItemId.set(evt.itemId, thinkingItems.length);
      }
      thinkingItems.push(evt);
      continue;
    }

    if (evt.itemId) {
      const existingIdx = execByItemId.get(evt.itemId);
      if (existingIdx !== undefined) {
        execItems[existingIdx] = evt;
        continue;
      }
      execByItemId.set(evt.itemId, execItems.length);
    }
    execItems.push(evt);
  }

  return { thinkingItems, execItems };
}

export const TurnCard: React.FC<TurnCardProps> = React.memo(({
  turn,
  isLatest,
  defaultExpandThinking = false,
  defaultExpandExec = false,
  thinkingSignal,
  execSignal,
  bulkFold,
  nowMs,
  onOpenFile,
  onOpenLink,
  onCopyText,
}) => {
  const [promptMode, setPromptMode] = useState<MessageFoldMode>(() =>
    isLongMessage(turn.prompt) ? 'clamped' : 'expanded',
  );
  const [replyMode, setReplyMode] = useState<MessageFoldMode>(() =>
    !isLatest && turn.finalReply && isLongMessage(turn.finalReply) ? 'clamped' : 'expanded',
  );
  // Thinking and Execution both default to folded so the final answer stays clean and prominent.
  const [thinkingExpanded, setThinkingExpanded] = useState<boolean>(defaultExpandThinking);
  const [execExpanded, setExecExpanded] = useState<boolean>(defaultExpandExec);
  const [expandedOutputs, setExpandedOutputs] = useState<Record<number, boolean>>({});

  useEffect(() => {
    if (!thinkingSignal || thinkingSignal.version === 0) return;
    setThinkingExpanded(thinkingSignal.expanded);
  }, [thinkingSignal]);

  useEffect(() => {
    if (!execSignal || execSignal.version === 0) return;
    setExecExpanded(execSignal.expanded);
  }, [execSignal]);

  useEffect(() => {
    if (!bulkFold || bulkFold.version === 0) return;
    setPromptMode(bulkFold.mode);
    setReplyMode(bulkFold.mode);
  }, [bulkFold]);

  const { thinkingItems, execItems } = useMemo(() => splitTurnEvents(turn), [turn]);

  const isRunning = turn.status === 'running';

  const thinkStats = useMemo(() => {
    let thoughts = 0;
    let updates = 0;
    for (const item of thinkingItems) {
      if (item.kind === 'reasoning') thoughts += 1;
      else updates += 1;
    }
    const parts: string[] = [];
    if (thoughts > 0) parts.push(`${thoughts} thought${thoughts === 1 ? '' : 's'}`);
    if (updates > 0) parts.push(`${updates} update${updates === 1 ? '' : 's'}`);
    return parts.join(' · ');
  }, [thinkingItems]);

  const execSummary = useMemo(() => {
    let commands = 0;
    let errors = 0;
    for (const item of execItems) {
      if (item.kind === 'command') commands += 1;
      else if (item.kind === 'error') errors += 1;
    }
    const parts: string[] = [];
    if (commands > 0) parts.push(`${commands} cmd${commands === 1 ? '' : 's'}`);
    if (turn.filesTouched.length > 0) {
      parts.push(`${turn.filesTouched.length} file${turn.filesTouched.length === 1 ? '' : 's'}`);
    }
    if (errors > 0) parts.push(`${errors} alert${errors === 1 ? '' : 's'}`);
    if (parts.length === 0) parts.push(`${execItems.length} step${execItems.length === 1 ? '' : 's'}`);
    return parts.join(' · ');
  }, [execItems, turn.filesTouched.length]);

  const durationMs = turn.startedAt
    ? (turn.endedAt ? Date.parse(turn.endedAt) : nowMs) - Date.parse(turn.startedAt)
    : 0;

  const toggleOutput = (seq: number) => {
    setExpandedOutputs((prev) => ({ ...prev, [seq]: !prev[seq] }));
  };

  const toggleMessageMode = (current: MessageFoldMode, setter: (next: MessageFoldMode) => void) => {
    setter(current === 'expanded' ? 'folded' : 'expanded');
  };

  const senderTitle =
    turn.sender === 'cat'
      ? 'Cat'
      : turn.sender === 'user'
        ? 'You'
        : 'Background';

  const senderRole =
    turn.sender === 'cat'
      ? 'Orchestrator'
      : turn.sender === 'user'
        ? 'Direct order'
        : 'External prompt';

  const promptLineCount = useMemo(() => countLines(turn.prompt), [turn.prompt]);
  const replyLineCount = useMemo(
    () => (turn.finalReply ? countLines(turn.finalReply) : 0),
    [turn.finalReply],
  );

  return (
    <article className={`crd-turn ${isRunning ? 'is-live' : ''}`}>
      {/* Sender Message Block */}
      <div className={`crd-msg crd-msg-prompt sender-${turn.sender}`}>
        <div className="crd-msg-head">
          <div className="crd-msg-author">
            <span className={`crd-avatar ${turn.sender}`}>
              {turn.sender === 'cat' ? (
                <CatIcon className="crd-icon-xs" />
              ) : turn.sender === 'external' ? (
                <RadarIcon className="crd-icon-xs" />
              ) : (
                <DragonIcon className="crd-icon-xs" />
              )}
            </span>
            <span className="crd-author-name">{senderTitle}</span>
            <span className="crd-author-role">{senderRole}</span>
            <span className="crd-turn-num">#{turn.index}</span>
          </div>

          <div className="crd-turn-meta">
            {turn.startedAt && <span className="crd-duration">{formatDuration(durationMs)}</span>}
            <span className={`crd-turn-status ${turn.status}`}>
              {turn.status === 'running' && <span className="crd-spinner" aria-hidden="true" />}
              {turn.status === 'running'
                ? 'Running'
                : turn.status === 'completed'
                  ? 'Done'
                  : turn.status === 'queued'
                    ? 'Queued'
                    : turn.status === 'interrupted'
                      ? 'Stopped'
                      : 'Failed'}
            </span>
            <button
              type="button"
              className="crd-fold-btn"
              title={promptMode === 'expanded' ? 'Fold message' : 'Unfold full message'}
              onClick={() => toggleMessageMode(promptMode, setPromptMode)}
            >
              {promptMode === 'expanded' ? '▾ Fold' : '▸ Unfold'}
            </button>
          </div>
        </div>

        {promptMode === 'folded' ? (
          <button
            type="button"
            className="crd-folded-preview"
            onClick={() => setPromptMode('expanded')}
          >
            <span className="crd-folded-text">{previewLine(turn.prompt)}</span>
            <span className="crd-folded-meta">{promptLineCount} lines · Unfold</span>
          </button>
        ) : (
          <div className={`crd-msg-body ${promptMode === 'clamped' ? 'is-clamped' : ''}`}>
            <MarkdownText
              text={turn.prompt}
              onOpenLink={onOpenLink}
              onCopyCode={(code) => onCopyText(code, 'code block')}
            />
            {promptMode === 'clamped' && (
              <div className="crd-clamp-fade">
                <button
                  type="button"
                  className="crd-clamp-btn"
                  onClick={() => setPromptMode('expanded')}
                >
                  Unfold full message ({promptLineCount} lines) ▾
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Thinking Drawer (Reasoning + Intermediate Dragon Updates) — Folded by Default */}
      {thinkingItems.length > 0 && (
        <div className="crd-trace-wrap crd-thinking-wrap">
          <button
            type="button"
            className="crd-trace-toggle"
            onClick={() => setThinkingExpanded((v) => !v)}
          >
            <span className="crd-trace-toggle-left">
              <span className="crd-caret">{thinkingExpanded ? '▾' : '▸'}</span>
              <SparkleIcon className="crd-icon-xs crd-think-icon" />
              <span className="crd-trace-title">Thinking</span>
              <span className="crd-trace-summary-pills">{thinkStats}</span>
            </span>
            <span className="crd-trace-action">{thinkingExpanded ? 'Fold' : 'Unfold'}</span>
          </button>

          {thinkingExpanded && (
            <div className="crd-thinking-list">
              {thinkingItems.map((evt) => {
                const body = evt.detail ?? evt.summary;
                return (
                  <div key={evt.seq} className={`crd-thinking-item kind-${evt.kind}`}>
                    <div className="crd-thinking-label">
                      {evt.kind === 'reasoning' ? 'Thought' : 'Progress update'}
                    </div>
                    <MarkdownText
                      text={body}
                      className="crd-md-subtle"
                      onOpenLink={onOpenLink}
                      onCopyCode={(code) => onCopyText(code, 'code block')}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Execution Drawer (Commands, File Edits, Alerts) — Folded by Default */}
      {execItems.length > 0 && (
        <div className="crd-trace-wrap">
          <button
            type="button"
            className="crd-trace-toggle"
            onClick={() => setExecExpanded((v) => !v)}
          >
            <span className="crd-trace-toggle-left">
              <span className="crd-caret">{execExpanded ? '▾' : '▸'}</span>
              <TerminalIcon className="crd-icon-xs crd-exec-icon" />
              <span className="crd-trace-title">Execution</span>
              <span className="crd-trace-summary-pills">{execSummary}</span>
            </span>
            <span className="crd-trace-action">{execExpanded ? 'Fold' : 'Inspect'}</span>
          </button>

          {execExpanded && (
            <div className="crd-trace-list">
              {execItems.map((evt) => {
                const isCmd = evt.kind === 'command';
                const isFileChange = evt.kind === 'file_change';
                const hasDetail = Boolean(evt.detail && evt.detail.trim().length > 0);
                const detailOpen = Boolean(expandedOutputs[evt.seq]);
                const lineCount = hasDetail ? evt.detail!.split(/\r?\n/).length : 0;

                return (
                  <div key={evt.seq} className={`crd-trace-item kind-${evt.kind}`}>
                    <div className="crd-trace-row">
                      <span className={`crd-trace-icon kind-${evt.kind}`}>
                        {isCmd ? (
                          <TerminalIcon />
                        ) : isFileChange ? (
                          <FileIcon />
                        ) : evt.kind === 'error' ? (
                          <AlertIcon />
                        ) : (
                          <span className="crd-bullet">•</span>
                        )}
                      </span>
                      <div className={`crd-trace-summary ${isCmd ? 'crd-trace-cmd' : ''}`}>
                        {isCmd ? evt.command || evt.summary : evt.summary}
                      </div>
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
                              : evt.status ?? 'done'}
                        </span>
                      )}
                    </div>

                    {hasDetail && (isCmd || isFileChange || evt.kind === 'error' || evt.kind === 'raw') && (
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

      {/* Dragon Final Answer — Always Preserved */}
      {turn.finalReply && (
        <div className="crd-msg crd-msg-reply">
          <div className="crd-msg-head">
            <div className="crd-msg-author">
              <span className="crd-avatar dragon">
                <DragonIcon className="crd-icon-xs" />
              </span>
              <span className="crd-author-name">Dragon</span>
              <span className="crd-author-role">Final answer</span>
            </div>
            <div className="crd-turn-meta">
              <button
                type="button"
                className="crd-fold-btn"
                title={replyMode === 'expanded' ? 'Fold reply' : 'Unfold full reply'}
                onClick={() => toggleMessageMode(replyMode, setReplyMode)}
              >
                {replyMode === 'expanded' ? '▾ Fold' : '▸ Unfold'}
              </button>
              <button
                type="button"
                className="crd-copy-mini"
                title="Copy Dragon reply"
                onClick={() => onCopyText(turn.finalReply!, 'Dragon reply')}
              >
                <CopyIcon />
                <span>Copy</span>
              </button>
            </div>
          </div>

          {replyMode === 'folded' ? (
            <button
              type="button"
              className="crd-folded-preview"
              onClick={() => setReplyMode('expanded')}
            >
              <span className="crd-folded-text">{previewLine(turn.finalReply)}</span>
              <span className="crd-folded-meta">{replyLineCount} lines · Unfold</span>
            </button>
          ) : (
            <div className={`crd-msg-body ${replyMode === 'clamped' ? 'is-clamped' : ''}`}>
              <MarkdownText
                text={turn.finalReply}
                onOpenLink={onOpenLink}
                onCopyCode={(code) => onCopyText(code, 'code block')}
              />
              {replyMode === 'clamped' && (
                <div className="crd-clamp-fade crd-clamp-fade-reply">
                  <button
                    type="button"
                    className="crd-clamp-btn"
                    onClick={() => setReplyMode('expanded')}
                  >
                    Unfold full answer ({replyLineCount} lines) ▾
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {turn.errorMessage && <div className="crd-error-banner">{turn.errorMessage}</div>}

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
});
