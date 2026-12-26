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

export interface SessionFolder {
  key: string;
  label: string;
  kind: 'current-chat' | 'chat' | 'project';
  runs: RunSummary[];
}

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

function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

/**
 * Group sessions into collapsible folders:
 * - All sessions belonging to the current Antigravity chat live in one "Current Chat" folder at the top.
 * - Sessions belonging to another Antigravity chat (same conversationId) are grouped together in one chat folder.
 * - Standalone / background ~/.codex sessions without a conversationId are grouped by project folder name.
 */
export function groupRunsIntoFolders(
  runs: RunSummary[],
  currentConversationId?: string,
): SessionFolder[] {
  const currentChatRuns: RunSummary[] = [];
  const otherChatMap = new Map<string, RunSummary[]>();
  const projectMap = new Map<string, RunSummary[]>();

  for (const r of runs) {
    if (currentConversationId && r.conversationId === currentConversationId) {
      currentChatRuns.push(r);
    } else if (r.conversationId) {
      const list = otherChatMap.get(r.conversationId) ?? [];
      list.push(r);
      otherChatMap.set(r.conversationId, list);
    } else {
      const proj = projectNameFromCwd(r.cwd);
      const list = projectMap.get(proj) ?? [];
      list.push(r);
      projectMap.set(proj, list);
    }
  }

  const folders: SessionFolder[] = [];

  if (currentChatRuns.length > 0) {
    const projects = new Set(currentChatRuns.map((r) => projectNameFromCwd(r.cwd)));
    const label =
      projects.size === 1
        ? `Current Chat · ${Array.from(projects)[0]}`
        : 'Current Chat';
    folders.push({
      key: 'chat:current',
      label,
      kind: 'current-chat',
      runs: currentChatRuns,
    });
  }

  const otherFolders: SessionFolder[] = [];

  // Count how many other chats share a project name so we only append a date/id suffix when disambiguating.
  const chatProjCounts = new Map<string, number>();
  for (const items of otherChatMap.values()) {
    const primaryProj = projectNameFromCwd(items[0]!.cwd);
    chatProjCounts.set(primaryProj, (chatProjCounts.get(primaryProj) ?? 0) + 1);
  }

  for (const [cid, items] of otherChatMap.entries()) {
    const primaryProj = projectNameFromCwd(items[0]!.cwd);
    const needsDisambig = (chatProjCounts.get(primaryProj) ?? 0) > 1 || projectMap.has(primaryProj);
    const latest = items[0]!.updatedAt;
    const label = needsDisambig
      ? `${primaryProj} · Chat ${formatShortDate(latest) || cid.slice(0, 6)}`
      : `${primaryProj} · Chat`;
    otherFolders.push({
      key: `chat:${cid}`,
      label,
      kind: 'chat',
      runs: items,
    });
  }

  for (const [project, items] of projectMap.entries()) {
    otherFolders.push({
      key: `proj:${project}`,
      label: project,
      kind: 'project',
      runs: items,
    });
  }

  // Sort non-current folders: folders with a running session first, then newest updatedAt.
  otherFolders.sort((a, b) => {
    const aRun = a.runs.some((r) => r.status === 'running') ? 1 : 0;
    const bRun = b.runs.some((r) => r.status === 'running') ? 1 : 0;
    if (aRun !== bRun) return bRun - aRun;
    const aTime = a.runs[0]?.updatedAt ?? '';
    const bTime = b.runs[0]?.updatedAt ?? '';
    return bTime.localeCompare(aTime);
  });

  return [...folders, ...otherFolders];
}

export const Sidebar: React.FC<SidebarProps> = ({
  runs,
  activeRunId,
  conversationId,
  onSelectRun,
  onNewPod,
  onOpenPalette,
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return runs;
    return runs.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.cwd.toLowerCase().includes(q) ||
        (r.model && r.model.toLowerCase().includes(q)) ||
        (r.gitBranch && r.gitBranch.toLowerCase().includes(q)),
    );
  }, [runs, query]);

  const folders = useMemo(
    () => groupRunsIntoFolders(filtered, conversationId),
    [filtered, conversationId],
  );
  const hasCurrentFolder = folders.some((f) => f.kind === 'current-chat');

  return (
    <aside className="crd-sidebar" aria-label="Session sidebar">
      <div className="side-brand">
        <div className="brand-medallions">
          <span className="medal medal-ag">
            <AntigravityIcon className="medal-svg-ag" size={22} />
          </span>
          <span className="medal medal-gpt">
            <CodexIcon className="medal-svg-cx" size={20} />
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
        <div className="side-search-row">
          <div className="search-field">
            <SearchIcon className="search-icon" />
            <input
              type="search"
              className="ctrl-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search sessions…"
            />
          </div>
          <button
            type="button"
            className="side-new-btn"
            title="Launch new Codex pod"
            onClick={onNewPod}
          >
            <PlusIcon />
          </button>
        </div>
      </div>

      <div className="side-list">
        {folders.length === 0 ? (
          <div className="empty-side">No matching Codex sessions.</div>
        ) : (
          folders.map((folder) => {
            const hasRunning = folder.runs.some((i) => i.status === 'running');
            const hasActive = folder.runs.some((i) => i.id === activeRunId);
            const defaultOpen =
              folder.kind === 'current-chat' || hasActive || hasRunning || !hasCurrentFolder;

            return (
              <details
                key={folder.key}
                className={`proj-group ${folder.kind === 'current-chat' ? 'is-current-chat' : ''}`}
                open={defaultOpen}
              >
                <summary className="proj-head">
                  <ChevronRightIcon className="proj-chevron" />
                  <FolderIcon className="proj-folder" />
                  <span className="proj-name" title={folder.label}>
                    {folder.label}
                  </span>
                  {hasRunning && <span className="status-dot running" />}
                  <span className="proj-count">{folder.runs.length}</span>
                </summary>

                <div className="proj-items">
                  {folder.runs.map((r) => {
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
                              <RadarIcon className="mini-icon mini-ext" size={11} />
                            ) : (
                              <AntigravityIcon className="mini-icon" size={11} />
                            )}
                            <ArrowRightIcon className="mini-arrow" size={9} />
                            <CodexIcon className="mini-icon" size={11} />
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
