import React, { useState } from 'react';
import type { JobKind, JobStatus, ProgressSnapshot, TrackedJob } from '../../shared/types.js';
import { CheckIcon, CloseIcon, GaugeIcon } from './Icons.js';

export function formatEta(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return 'Calculating…';
  if (seconds <= 0) return 'Done';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `~${h}h ${m}m left`;
  if (m > 0) return `~${m}m ${rem}s left`;
  return `~${rem}s left`;
}

function formatElapsed(seconds: number | undefined): string | null {
  if (seconds === undefined || !Number.isFinite(seconds)) return null;
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(rem).padStart(2, '0')}s`;
  return `${rem}s`;
}

function formatFraction(snap: ProgressSnapshot): string | null {
  if (snap.current === undefined || snap.total === undefined) return null;
  const cur = Number.isInteger(snap.current) ? snap.current.toLocaleString('en-US') : snap.current.toFixed(2);
  const tot = Number.isInteger(snap.total) ? snap.total.toLocaleString('en-US') : snap.total.toFixed(2);
  return snap.unit ? `${cur} / ${tot} ${snap.unit}` : `${cur} / ${tot}`;
}

function kindLabel(kind: JobKind): string {
  if (kind === 'training') return 'Training';
  if (kind === 'download') return 'Download';
  if (kind === 'build') return 'Build';
  return 'Task';
}

interface ProgressCardProps {
  title: string;
  kind?: JobKind;
  status?: JobStatus;
  progress: ProgressSnapshot;
  errorMessage?: string;
  compact?: boolean;
  onDismiss?: () => void;
}

export const ProgressCard: React.FC<ProgressCardProps> = React.memo(
  ({ title, kind = 'training', status = 'running', progress, errorMessage, compact, onDismiss }) => {
    const hasPercent = typeof progress.percent === 'number' && Number.isFinite(progress.percent);
    const pct = hasPercent ? Math.max(0, Math.min(100, progress.percent!)) : undefined;
    const fraction = formatFraction(progress);
    const elapsed = formatElapsed(progress.elapsedSeconds);
    const metricEntries = progress.metrics ? Object.entries(progress.metrics).slice(0, 6) : [];
    const isRunning = status === 'running';
    const isDone = status === 'completed';

    return (
      <div className={`crd-progress-card status-${status} ${compact ? 'is-compact' : ''}`}>
        <div className="crd-progress-head">
          <div className="crd-progress-title-row">
            <span className={`crd-progress-kind kind-${kind}`}>
              <GaugeIcon className="crd-icon-xs" />
              <span>{kindLabel(kind)}</span>
            </span>
            <span className="crd-progress-title" title={title}>
              {progress.label || title}
            </span>
            {progress.stage && <span className="crd-progress-stage">{progress.stage}</span>}
          </div>

          <div className="crd-progress-right">
            {isDone ? (
              <span className="crd-progress-done-badge">
                <CheckIcon />
                <span>100%</span>
              </span>
            ) : (
              <span className="crd-progress-pct">
                {pct !== undefined ? `${pct.toFixed(pct % 1 === 0 ? 0 : 1)}%` : 'Running'}
              </span>
            )}
            {onDismiss && (
              <button
                type="button"
                className="crd-progress-dismiss"
                title="Dismiss progress tracker"
                onClick={onDismiss}
              >
                <CloseIcon />
              </button>
            )}
          </div>
        </div>

        {/* Warm Terracotta Progress Track */}
        <div
          className={`crd-progress-track ${!hasPercent && isRunning ? 'is-indeterminate' : ''}`}
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="crd-progress-fill"
            style={hasPercent ? { width: `${pct}%` } : undefined}
          />
        </div>

        {/* Stats Row: Step/Size, Rate, Elapsed, ETA */}
        <div className="crd-progress-stats">
          <div className="crd-progress-stats-left">
            {fraction && <span className="crd-stat-item">{fraction}</span>}
            {progress.rateText && <span className="crd-stat-item crd-stat-rate">{progress.rateText}</span>}
            {elapsed && <span className="crd-stat-muted">Elapsed {elapsed}</span>}
          </div>
          <div className="crd-progress-eta">
            {isRunning ? (
              <span>ETA {formatEta(progress.etaSeconds)}</span>
            ) : status === 'completed' ? (
              <span className="eta-done">Completed</span>
            ) : status === 'failed' ? (
              <span className="eta-fail">Failed</span>
            ) : (
              <span>Stopped</span>
            )}
          </div>
        </div>

        {/* Live ML Metrics Pills (loss, reward, lr, etc.) */}
        {metricEntries.length > 0 && (
          <div className="crd-progress-metrics">
            {metricEntries.map(([k, v]) => (
              <span key={k} className="crd-metric-pill">
                <span className="crd-metric-k">{k}</span>
                <span className="crd-metric-v">{v}</span>
              </span>
            ))}
          </div>
        )}

        {errorMessage && <div className="crd-progress-error">{errorMessage}</div>}
      </div>
    );
  },
);

export const JobProgressTray: React.FC<{
  jobs: TrackedJob[];
  onDismissJob: (jobId: string) => void;
}> = React.memo(({ jobs, onDismissJob }) => {
  const [collapsed, setCollapsed] = useState(false);

  if (jobs.length === 0) return null;

  const primary = jobs.find((j) => j.status === 'running') ?? jobs[0]!;
  const primaryPct =
    typeof primary.progress.percent === 'number' && Number.isFinite(primary.progress.percent)
      ? Math.max(0, Math.min(100, primary.progress.percent))
      : undefined;

  if (collapsed) {
    return (
      <div className="crd-job-tray is-collapsed">
        <button
          type="button"
          className={`crd-job-mini-bar status-${primary.status}`}
          onClick={() => setCollapsed(false)}
          title="Expand tracked progress cards"
        >
          <span className="crd-job-mini-left">
            <GaugeIcon className="crd-icon-xs" />
            <span className="crd-job-mini-title">{primary.progress.label || primary.title}</span>
            {jobs.length > 1 && <span className="crd-job-mini-more">+{jobs.length - 1}</span>}
          </span>
          <span className="crd-job-mini-right">
            <span className="crd-progress-pct">
              {primaryPct !== undefined ? `${primaryPct.toFixed(primaryPct % 1 === 0 ? 0 : 1)}%` : 'Live'}
            </span>
            {primary.status === 'running' && (
              <span className="crd-job-mini-eta">{formatEta(primary.progress.etaSeconds)}</span>
            )}
            <span className="trace-chevron">▾</span>
          </span>
          <span className="crd-job-mini-track" aria-hidden="true">
            <span
              className="crd-job-mini-fill"
              style={primaryPct !== undefined ? { width: `${primaryPct}%` } : undefined}
            />
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="crd-job-tray">
      <div className="crd-job-tray-bar">
        <span className="crd-job-tray-label">
          <GaugeIcon className="crd-icon-xs" />
          <span>
            {jobs.length} tracked job{jobs.length === 1 ? '' : 's'}
          </span>
        </span>
        <button
          type="button"
          className="crd-fold-btn"
          onClick={() => setCollapsed(true)}
          title="Collapse progress tray to single line"
        >
          ▴ Compact
        </button>
      </div>
      {jobs.map((job) => (
        <ProgressCard
          key={job.id}
          title={job.title}
          kind={job.kind}
          status={job.status}
          progress={job.progress}
          errorMessage={job.errorMessage}
          onDismiss={() => onDismissJob(job.id)}
        />
      ))}
    </div>
  );
});
