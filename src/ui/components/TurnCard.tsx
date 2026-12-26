import React, { useEffect, useMemo, useState } from 'react';
import type { FileTouch, TokenUsage, TraceEvent, Turn } from '../../shared/types.js';
import {
  AlertIcon,
  AntigravityIcon,
  CheckIcon,
  CodexIcon,
  CopyIcon,
  OpenFileIcon,
  RadarIcon,
  SparkleIcon,
} from './Icons.js';
import { DiffView, MarkdownText } from './MarkdownText.js';
import { ProgressCard } from './ProgressCard.js';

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
  model?: string;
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
  onLoadEventDetail?: (seq: number) => void;
}

function formatDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatStamp(iso: string): string {
  try {
    const d = new Date(iso);
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${mo}-${da} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

function formatTokenLine(usage?: TokenUsage): { headline: string; details: string } | null {
  if (!usage) return null;
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const cached = usage.cachedInputTokens ?? 0;
  const total = input + output;
  if (total <= 0) return null;
  const totalText = total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total);
  const cachePct = input > 0 ? Math.round((cached / input) * 100) : 0;
  const headline =
    cachePct > 0
      ? `Turn total ${totalText} tokens, ${cachePct}% cached`
      : `Turn total ${totalText} tokens`;
  const parts = [`Input ${input.toLocaleString('en-US')}`, `Output ${output.toLocaleString('en-US')}`];
  if (cached > 0) parts.push(`Cached ${cached.toLocaleString('en-US')}`);
  if (usage.reasoningOutputTokens) {
    parts.push(`Reasoning ${usage.reasoningOutputTokens.toLocaleString('en-US')}`);
  }
  return { headline, details: parts.join(' · ') };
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

    if (evt.kind === 'status' || evt.kind === 'usage') {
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

function shortChipPath(displayPath: string): string {
  if (!displayPath.startsWith('/')) return displayPath;
  const parts = displayPath.split('/').filter(Boolean);
  if (parts.length <= 2) return displayPath;
  return `…/${parts.slice(-2).join('/')}`;
}

function formatFileKindLabel(action: FileTouch['action']): { label: string; cls: string } {
  if (action === 'created') return { label: 'Added', cls: 'k-add' };
  if (action === 'deleted') return { label: 'Deleted', cls: 'k-del' };
  if (action === 'modified') return { label: 'Modified', cls: 'k-upd' };
  return { label: 'Edited', cls: 'k-write' };
}

export const TurnCard: React.FC<TurnCardProps> = React.memo(
  ({
    turn,
    model,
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
    onLoadEventDetail,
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
    const [tokenExpanded, setTokenExpanded] = useState(false);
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
    const tokenLine = useMemo(() => formatTokenLine(turn.tokenUsage), [turn.tokenUsage]);

    const isRunning = turn.status === 'running';
    const durationMs = turn.startedAt
      ? (turn.endedAt ? Date.parse(turn.endedAt) : nowMs || Date.now()) - Date.parse(turn.startedAt)
      : 0;
    const durationText = turn.startedAt ? formatDuration(durationMs) : '';

    const thinkSummary = useMemo(() => {
      let thoughts = 0;
      let updates = 0;
      for (const item of thinkingItems) {
        if (item.kind === 'reasoning') thoughts += 1;
        else updates += 1;
      }
      const parts: string[] = [];
      if (thoughts > 0) parts.push(`${thoughts} thought${thoughts === 1 ? '' : 's'}`);
      if (updates > 0) parts.push(`${updates} update${updates === 1 ? '' : 's'}`);
      return parts.join(', ');
    }, [thinkingItems]);

    const execSummary = useMemo(() => {
      let cmds = 0;
      let errs = 0;
      for (const item of execItems) {
        if (item.kind === 'command') cmds += 1;
        else if (item.kind === 'error') errs += 1;
      }
      const parts: string[] = [];
      if (cmds > 0) parts.push(`${cmds} command${cmds === 1 ? '' : 's'}`);
      if (turn.filesTouched.length > 0) {
        parts.push(`${turn.filesTouched.length} file${turn.filesTouched.length === 1 ? '' : 's'}`);
      }
      if (errs > 0) parts.push(`${errs} alert${errs === 1 ? '' : 's'}`);
      if (durationText) parts.push(durationText);
      if (parts.length === 0) parts.push(`${execItems.length} step${execItems.length === 1 ? '' : 's'}`);
      return parts.join(', ');
    }, [execItems, turn.filesTouched.length, durationText]);

    useEffect(() => {
      if (!thinkingExpanded || !onLoadEventDetail) return;
      for (const evt of thinkingItems) {
        if (evt.hasDetail && !evt.detail) {
          onLoadEventDetail(evt.seq);
        }
      }
    }, [thinkingExpanded, thinkingItems, onLoadEventDetail]);

    const toggleOutput = (evt: TraceEvent) => {
      const willOpen = !expandedOutputs[evt.seq];
      setExpandedOutputs((prev) => ({ ...prev, [evt.seq]: willOpen }));
      if (willOpen && evt.hasDetail && !evt.detail && onLoadEventDetail) {
        onLoadEventDetail(evt.seq);
      }
    };

    const senderLabel =
      turn.sender === 'cat'
        ? 'Antigravity'
        : turn.sender === 'user'
          ? 'You · Direct'
          : 'Background';

    const promptLineCount = useMemo(() => countLines(turn.prompt), [turn.prompt]);
    const replyLineCount = useMemo(
      () => (turn.finalReply ? countLines(turn.finalReply) : 0),
      [turn.finalReply],
    );

    const hasDragonSection =
      isRunning ||
      thinkingItems.length > 0 ||
      execItems.length > 0 ||
      Boolean(turn.finalReply) ||
      Boolean(turn.errorMessage) ||
      Boolean(turn.liveProgress) ||
      turn.status === 'queued';

    return (
      <section className="round-pair">
        {/* 1. Right-Aligned Dispatcher Bubble (Antigravity / Cat or You) */}
        <div className="msg-row from-right">
          <div className="msg-col ag-col">
            <div className="speaker-line right">
              <span className="speaker-time">{formatStamp(turn.createdAt)}</span>
              <span className="round-tag">Turn #{turn.index}</span>
              <span className="speaker-name">{senderLabel}</span>
              <button
                type="button"
                className="crd-fold-btn"
                title={promptMode === 'expanded' ? 'Fold message' : 'Unfold full message'}
                onClick={() => setPromptMode(promptMode === 'expanded' ? 'folded' : 'expanded')}
              >
                {promptMode === 'expanded' ? '▾ Fold' : '▸ Unfold'}
              </button>
              <span className="avatar avatar-ag">
                {turn.sender === 'external' ? (
                  <RadarIcon className="avatar-svg" />
                ) : (
                  <AntigravityIcon className="avatar-svg" />
                )}
              </span>
            </div>

            <div className="bubble-dispatch bubble-right">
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
                    <div className="crd-clamp-fade crd-clamp-fade-bubble">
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
          </div>
        </div>

        {/* 2. Left-Aligned Executor Editorial Column (Codex / Dragon) */}
        {hasDragonSection && (
          <div className="msg-row from-left">
            <div className="msg-col codex-col">
              <div className="speaker-line">
                <span className="avatar avatar-cx">
                  <CodexIcon className="avatar-svg" />
                </span>
                <span className="speaker-name">Codex</span>
                {model && <span className="model-tag">{model}</span>}
                {isRunning && (
                  <span className="live-chip">
                    <span className="pulse-dot" />
                    <span>Running</span>
                  </span>
                )}
                {turn.status === 'queued' && <span className="round-tag">Queued</span>}
                {turn.status === 'interrupted' && <span className="step-pill st-run">Stopped</span>}
                {turn.status === 'failed' && <span className="step-pill st-err">Failed</span>}
              </div>

              <div className="exec-content exec-align-left">
                {/* Token & Cache Usage Line (matching screenshot `▸ 本轮合计 18.3k tokens, 缓存占比 82%`) */}
                {tokenLine && (
                  <div className="token-summary-wrap">
                    <button
                      type="button"
                      className="token-summary-btn"
                      onClick={() => setTokenExpanded((v) => !v)}
                    >
                      <span>{tokenExpanded ? '▾' : '▸'}</span>
                      <span>{tokenLine.headline}</span>
                    </button>
                    {tokenExpanded && <div className="token-summary-detail">{tokenLine.details}</div>}
                  </div>
                )}

                {/* Auto-Detected Live Training / Download Progress Bar for this Turn */}
                {turn.liveProgress && (
                  <ProgressCard
                    title={turn.liveProgress.label || 'Live command progress'}
                    kind={
                      turn.liveProgress.unit === 'GB' ||
                      turn.liveProgress.unit === 'MB' ||
                      turn.liveProgress.unit === 'KB' ||
                      turn.liveProgress.unit === 'B' ||
                      Boolean(turn.liveProgress.rateText && /B\/s/i.test(turn.liveProgress.rateText))
                        ? 'download'
                        : 'training'
                    }
                    status={isRunning ? 'running' : turn.status === 'completed' ? 'completed' : 'stopped'}
                    progress={turn.liveProgress}
                    compact
                  />
                )}

                {/* Collapsible Thinking Drawer (Reasoning + Intermediate Updates) — Folded by Default */}
                {thinkingItems.length > 0 && (
                  <div className="trace-drawer trace-thinking">
                    <button
                      type="button"
                      className="trace-summary"
                      data-complete="true"
                      onClick={() => setThinkingExpanded((v) => !v)}
                    >
                      <span className="trace-icon">
                        <SparkleIcon />
                      </span>
                      <span className="trace-label">
                        Thinking · {thinkSummary}
                      </span>
                      <span className="trace-chevron">{thinkingExpanded ? '▴' : '▾'}</span>
                    </button>

                    {thinkingExpanded && (
                      <div className="trace-body">
                        {thinkingItems.map((evt) => (
                          <div key={evt.seq} className="step step-note">
                            <div className="step-text">
                              <MarkdownText
                                text={evt.detail ?? evt.summary}
                                className="crd-md-subtle"
                                onOpenLink={onOpenLink}
                                onCopyCode={(code) => onCopyText(code, 'code block')}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Collapsible Execution Trail Drawer (Vertical Terracotta Dot-Line) — Folded by Default */}
                {(execItems.length > 0 || isRunning) && (
                  <div className={`trace-drawer ${isRunning ? 'is-running' : ''}`}>
                    <button
                      type="button"
                      className="trace-summary"
                      data-complete={isRunning ? undefined : 'true'}
                      onClick={() => setExecExpanded((v) => !v)}
                    >
                      <span className="trace-icon">
                        {isRunning ? <span className="crd-spinner" /> : '✦'}
                      </span>
                      <span className="trace-label">
                        {isRunning
                          ? `Execution running · ${execSummary || 'working…'}`
                          : `Execution complete · ${execSummary}`}
                      </span>
                      {!isRunning && turn.status === 'completed' && (
                        <span className="success-tick" aria-label="Completed">
                          <CheckIcon />
                        </span>
                      )}
                      <span className="trace-chevron">{execExpanded ? '▴' : '▾'}</span>
                    </button>

                    {isRunning && (
                      <div className="running-bar-wrap">
                        <div className="running-bar-fill" />
                      </div>
                    )}

                    {execExpanded && (
                      <div className="trace-body">
                        {execItems.length === 0 ? (
                          <div className="step-wait">Waiting for Codex tool calls…</div>
                        ) : (
                          execItems.map((evt) => {
                            const isCmd = evt.kind === 'command';
                            const isFile = evt.kind === 'file_change';
                            const hasDetail = Boolean(
                              (evt.detail && evt.detail.trim().length > 0) || evt.hasDetail,
                            );
                            const isOpen = Boolean(expandedOutputs[evt.seq]);

                            if (isFile) {
                              const primaryFile = evt.files?.[0];
                              const kindInfo = formatFileKindLabel(primaryFile?.action ?? 'modified');
                              return (
                                <div key={evt.seq} className="step">
                                  <div className={`step-box ${isOpen ? 'is-open' : ''}`}>
                                    <div className="step-summary-row">
                                      <span className={`file-kind ${kindInfo.cls}`}>{kindInfo.label}</span>
                                      <button
                                        type="button"
                                        className="file-name-btn"
                                        title={primaryFile ? `Open ${primaryFile.path}` : evt.summary}
                                        onClick={() => {
                                          if (primaryFile) onOpenFile(primaryFile);
                                        }}
                                      >
                                        {primaryFile ? primaryFile.displayPath : evt.summary}
                                      </button>
                                      {hasDetail && (
                                        <button
                                          type="button"
                                          className="diff-hint-btn"
                                          onClick={() => toggleOutput(evt)}
                                        >
                                          {isOpen ? 'Hide diff ▴' : 'View diff ▾'}
                                        </button>
                                      )}
                                    </div>
                                    {isOpen && hasDetail && (
                                      <div className="step-detail-panel">
                                        {evt.detail ? (
                                          <DiffView diff={evt.detail} />
                                        ) : (
                                          <div className="step-wait">Loading diff…</div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            }

                            if (isCmd) {
                              const cmdText = evt.command || evt.summary;
                              const isCmdRunning = evt.status === 'in_progress';
                              const pillCls = isCmdRunning
                                ? 'st-run'
                                : evt.exitCode === 0
                                  ? 'st-ok'
                                  : 'st-err';
                              const pillText = isCmdRunning
                                ? 'Running'
                                : evt.exitCode === 0
                                  ? 'Passed'
                                  : evt.exitCode !== undefined
                                    ? `Exit ${evt.exitCode}`
                                    : 'Done';

                              return (
                                <div key={evt.seq} className="step">
                                  <div className={`step-box ${isOpen ? 'is-open' : ''}`}>
                                    <button
                                      type="button"
                                      className="step-summary-row step-summary-btn"
                                      onClick={() => hasDetail && toggleOutput(evt)}
                                    >
                                      <span className="step-icon mono">$</span>
                                      <span className="cmd-preview">{cmdText}</span>
                                      <span className={`step-pill ${pillCls}`}>{pillText}</span>
                                    </button>
                                    {isCmdRunning && (
                                      <div className="command-progress is-waiting">
                                        <div className="command-track">
                                          <i />
                                        </div>
                                        <span className="command-percent">…</span>
                                      </div>
                                    )}
                                    {isOpen && hasDetail && (
                                      <div className="step-detail-panel">
                                        {evt.detail ? (
                                          <>
                                            <div className="step-detail-actions">
                                              <button
                                                type="button"
                                                className="crd-copy-mini"
                                                onClick={() => onCopyText(evt.detail!, 'Command output')}
                                              >
                                                <CopyIcon />
                                                <span>Copy output</span>
                                              </button>
                                            </div>
                                            <pre className="step-out">{evt.detail}</pre>
                                          </>
                                        ) : (
                                          <div className="step-wait">Loading output…</div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div key={evt.seq} className={`step step-note ${evt.kind === 'error' ? 'step-err-note' : ''}`}>
                                {evt.kind === 'error' && <AlertIcon className="crd-icon-xs" />}
                                <div className="step-text">{evt.summary}</div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Elevated Final Answer Card (matching exact white card + terracotta notch) */}
                {turn.finalReply && (
                  <div className="reply-card">
                    <div className="reply-card-tools">
                      <button
                        type="button"
                        className="crd-fold-btn"
                        title={replyMode === 'expanded' ? 'Fold reply' : 'Unfold full reply'}
                        onClick={() => setReplyMode(replyMode === 'expanded' ? 'folded' : 'expanded')}
                      >
                        {replyMode === 'expanded' ? '▾ Fold' : '▸ Unfold'}
                      </button>
                      <button
                        type="button"
                        className="crd-copy-mini"
                        title="Copy final answer"
                        onClick={() => onCopyText(turn.finalReply!, 'Final answer')}
                      >
                        <CopyIcon />
                        <span>Copy</span>
                      </button>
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
                      <div className={`crd-msg-body rich-body ${replyMode === 'clamped' ? 'is-clamped' : ''}`}>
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

                    {turn.filesTouched.length > 0 && (
                      <div className="touched-row">
                        {turn.filesTouched.map((file) => (
                          <button
                            key={file.path}
                            type="button"
                            className="touched-chip"
                            title={`Open ${file.path}`}
                            onClick={() => onOpenFile(file)}
                          >
                            <span className={`crd-file-action ${file.action}`}>
                              {file.action === 'created' ? 'A' : file.action === 'deleted' ? 'D' : 'M'}
                            </span>
                            <span className="crd-file-name">{shortChipPath(file.displayPath)}</span>
                            {(file.additions !== undefined || file.deletions !== undefined) && (
                              <span className="crd-diff-nums">
                                {file.additions ? <span className="add">+{file.additions}</span> : null}
                                {file.deletions ? <span className="del">-{file.deletions}</span> : null}
                              </span>
                            )}
                            <OpenFileIcon className="touched-open-ic" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {turn.errorMessage && <div className="crd-error-banner">{turn.errorMessage}</div>}
              </div>
            </div>
          </div>
        )}
      </section>
    );
  },
);
