import React, { useMemo, useState } from 'react';
import type { RunSummary } from '../../shared/types.js';
import {
  AntigravityIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  CodexIcon,
  FolderIcon,
  PlusIcon,
  RadarIcon,
  SearchIcon,
} from './Icons.js';

export type SidebarScope = 'all' | 'current' | 'running' | 'external';

interface SidebarProps {
  runs: RunSummary[];
  activeRunId?: string;
  conversationId?: string;
  onSelectRun: (runId: string) => void;
  onNewPod: () => void;
  onOpenPalette: () => void;
}

function projectNameFromCwd(cwd: string): string {
  const parts = cwd.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || cwd || 'workspace';
}

function formatClock(iso: string): string {
  try {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function groupRunsByProject(runs: RunSummary[]): Array<{ project: string; runs: RunSummary[] }> {
  const map = new Map<string, RunSummary[]>();
  for (const r of runs) {
    const proj = projectNameFromCwd(r.cwd);
    const list = map.get(proj) ?? [];
    list.push(r);
    map.set(proj, list);
  }
  return Array.from(map.entries()).map(([project, items]) => ({ project, runs: items }));
}

export const Sidebar: React.FC<SidebarProps> = ({
  runs,
  activeRunId,
  conversationId,
  onSelectRun,
  onNewPod,
  onOpenPalette,
}) => {
  const [scope, setScope] = useState<SidebarScope>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return runs.filter((r) => {
      if (scope === 'current' && conversationId && r.conversationId !== conversationId) return false;
      if (scope === 'running' && r.status !== 'running') return false;
      if (scope === 'external' && r.source !== 'external') return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.cwd.toLowerCase().includes(q) ||
        (r.model && r.model.toLowerCase().includes(q)) ||
        (r.gitBranch && r.gitBranch.toLowerCase().includes(q))
      );
    });
  }, [runs, scope, query, conversationId]);

  const groups = useMemo(() => groupRunsByProject(filtered), [filtered]);

  return (
    <aside className="crd-sidebar" aria-label="Session sidebar">
      <div className="side-brand">
        <div className="brand-medallions">
          <span className="medal medal-ag">
            <AntigravityIcon className="medal-svg-ag" />
          </span>
          <span className="medal medal-gpt">
            <CodexIcon className="medal-svg-cx" />
          </span>
        </div>
        <div className="brand-copy">
          <span className="brand-title">
            Antigravity<span className="brand-x">×</span>Codex
          </span>
          <span className="brand-sub">Cat Ride Dragon · Live Monitor</span>
        </div>
      </div>

      <div className="side-head">
        <div className="side-scope-row">
          <select
            className="ctrl-select"
            aria-label="Filter session scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as SidebarScope)}
          >
            <option value="all">All conversations ({runs.length})</option>
            <option value="current">Current chat</option>
            <option value="running">Running now</option>
            <option value="external">Background (~/.codex)</option>
          </select>
          <button
            type="button"
            className="side-new-btn"
            title="Launch new parallel Codex pod"
            onClick={onNewPod}
          >
            <PlusIcon />
          </button>
        </div>

        <div className="search-field">
          <SearchIcon className="search-icon" />
          <input
            type="search"
            className="ctrl-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations…"
          />
        </div>
      </div>

      <div className="side-list">
        {groups.length === 0 ? (
          <div className="empty-side">No matching Codex sessions.</div>
        ) : (
          groups.map(({ project, runs: items }) => {
            const hasRunning = items.some((i) => i.status === 'running');
            return (
              <details key={project} className="proj-group" open>
                <summary className="proj-head">
                  <ChevronRightIcon className="proj-chevron" />
                  <FolderIcon className="proj-folder" />
                  <span className="proj-name" title={project}>
                    {project}
                  </span>
                  {hasRunning && <span className="status-dot running" />}
                  <span className="proj-count">{items.length}</span>
                </summary>

                <div className="proj-items">
                  {items.map((r) => {
                    const isActive = r.id === activeRunId;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className={`side-item ${isActive ? 'active' : ''}`}
                        onClick={() => onSelectRun(r.id)}
                      >
                        <div className="side-item-head">
                          <span className="side-title" title={r.title}>
                            {r.title}
                          </span>
                          <span
                            className={`status-dot ${
                              r.status === 'running'
                                ? 'running'
                                : r.status === 'error'
                                  ? 'error'
                                  : 'done'
                            }`}
                          />
                        </div>
                        <div className="side-meta">
                          <span className="dir-icons">
                            {r.source === 'external' ? (
                              <RadarIcon className="mini-icon mini-ext" />
                            ) : (
                              <AntigravityIcon className="mini-icon" />
                            )}
                            <ArrowRightIcon className="mini-arrow" />
                            <CodexIcon className="mini-icon" />
                          </span>
                          <span className="side-meta-txt">
                            {formatClock(r.updatedAt)}
                            {r.model ? ` · ${r.model}` : ` · ${r.turnCount}t`}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </details>
            );
          })
        )}
      </div>

      <div className="side-foot">
        <button type="button" className="side-foot-btn" onClick={onOpenPalette}>
          <SearchIcon />
          <span>Quick Jump</span>
          <kbd>⌘K</kbd>
        </button>
      </div>
    </aside>
  );
};
