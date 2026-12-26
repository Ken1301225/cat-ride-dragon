import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { RunSummary } from '../../shared/types.js';
import { BranchIcon, CloseIcon, GaugeIcon, PlusIcon, RadarIcon, RefreshIcon, SearchIcon } from './Icons.js';

interface JumpPaletteProps {
  open: boolean;
  runs: RunSummary[];
  activeRunId?: string;
  onClose: () => void;
  onSelectRun: (runId: string) => void;
  onNewPod: () => void;
  onTrackJob: () => void;
  onRefresh: () => void;
  onOpenReview: () => void;
}

interface PaletteItem {
  id: string;
  group: 'Actions' | 'Live Pods' | 'Managed Pods' | 'Background Codex';
  label: string;
  sublabel?: string;
  badge?: string;
  status?: RunSummary['status'];
  isExternal?: boolean;
  onRun: () => void;
}

export const JumpPalette: React.FC<JumpPaletteProps> = ({
  open,
  runs,
  activeRunId,
  onClose,
  onSelectRun,
  onNewPod,
  onTrackJob,
  onRefresh,
  onOpenReview,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [
      {
        id: 'act-new',
        group: 'Actions',
        label: 'New Codex Pod',
        sublabel: 'Launch an isolated worktree or workspace Dragon pod',
        badge: 'Pod',
        onRun: () => {
          onClose();
          onNewPod();
        },
      },
      {
        id: 'act-track',
        group: 'Actions',
        label: 'Track Training / Download Progress',
        sublabel: 'Attach a progress bar with live ETA and log-file tailing',
        badge: 'ETA',
        onRun: () => {
          onClose();
          onTrackJob();
        },
      },
      {
        id: 'act-review',
        group: 'Actions',
        label: 'Open Diff Review',
        sublabel: 'Inspect changes and add line-level review comments',
        badge: 'Diff',
        onRun: () => {
          onClose();
          onOpenReview();
        },
      },
      {
        id: 'act-refresh',
        group: 'Actions',
        label: 'Rescan Sessions',
        sublabel: 'Sync managed pods and ~/.codex/sessions/',
        badge: 'Sync',
        onRun: () => {
          onClose();
          onRefresh();
        },
      },
    ];

    for (const run of runs) {
      const group: PaletteItem['group'] =
        run.status === 'running'
          ? 'Live Pods'
          : run.source === 'external'
            ? 'Background Codex'
            : 'Managed Pods';
      out.push({
        id: run.id,
        group,
        label: run.title,
        sublabel: [run.gitBranch ? `⎇ ${run.gitBranch}` : undefined, run.cwd, `${run.turnCount} turns`]
          .filter(Boolean)
          .join(' · '),
        badge: run.id === activeRunId ? 'Active' : run.source === 'external' ? 'BG' : undefined,
        status: run.status,
        isExternal: run.source === 'external',
        onRun: () => {
          onClose();
          onSelectRun(run.id);
        },
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return out;
    return out.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.sublabel && item.sublabel.toLowerCase().includes(q)) ||
        item.group.toLowerCase().includes(q),
    );
  }, [runs, activeRunId, query, onClose, onSelectRun, onNewPod, onTrackJob, onRefresh, onOpenReview]);

  useEffect(() => {
    setSelectedIndex((idx) => Math.min(idx, Math.max(0, items.length - 1)));
  }, [items.length]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((idx) => (items.length ? (idx + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((idx) => (items.length ? (idx - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[selectedIndex]) {
      e.preventDefault();
      items[selectedIndex]!.onRun();
    }
  };

  return (
    <div className="crd-overlay" onClick={onClose}>
      <div
        className="crd-palette"
        role="dialog"
        aria-label="Jump to pod or action"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="crd-palette-head">
          <SearchIcon className="crd-icon-sm" />
          <input
            ref={inputRef}
            className="crd-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to pod, branch, background session, or action…"
          />
          <button type="button" className="crd-close-btn" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>

        <div className="crd-palette-list">
          {items.length === 0 ? (
            <div className="crd-palette-empty">No matching pods or actions.</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`crd-palette-row ${idx === selectedIndex ? 'selected' : ''}`}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={item.onRun}
              >
                <span className="crd-palette-icon">
                  {item.status ? (
                    <span
                      className={`status-dot ${
                        item.status === 'running'
                          ? 'running'
                          : item.status === 'error'
                            ? 'error'
                            : 'done'
                      }`}
                    />
                  ) : item.id === 'act-new' ? (
                    <PlusIcon />
                  ) : item.id === 'act-track' ? (
                    <GaugeIcon className="crd-icon-xs" />
                  ) : item.id === 'act-refresh' ? (
                    <RefreshIcon className="crd-icon-xs" />
                  ) : (
                    <BranchIcon />
                  )}
                </span>
                <span className="crd-palette-main">
                  <span className="crd-palette-label">
                    {item.isExternal && <RadarIcon className="crd-icon-xs" />}
                    <span>{item.label}</span>
                  </span>
                  {item.sublabel && <span className="crd-palette-sub">{item.sublabel}</span>}
                </span>
                {item.badge && <span className="crd-palette-badge">{item.badge}</span>}
              </button>
            ))
          )}
        </div>
        <div className="crd-palette-foot">
          <span>↑↓ navigate</span>
          <span>↵ select</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
};
