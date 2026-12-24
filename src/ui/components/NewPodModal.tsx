import React, { useEffect, useState } from 'react';
import type { SandboxMode } from '../../shared/types.js';
import { BranchIcon, CloseIcon } from './Icons.js';

interface NewPodModalProps {
  open: boolean;
  defaultCwd: string;
  creating: boolean;
  onClose: () => void;
  onCreate: (params: {
    title: string;
    prompt: string;
    cwd: string;
    sandbox: SandboxMode;
    worktree: boolean;
  }) => Promise<void>;
}

export const NewPodModal: React.FC<NewPodModalProps> = ({
  open,
  defaultCwd,
  creating,
  onClose,
  onCreate,
}) => {
  const [title, setTitle] = useState('');
  const [cwd, setCwd] = useState(defaultCwd);
  const [prompt, setPrompt] = useState('');
  const [sandbox, setSandbox] = useState<SandboxMode>('workspace-write');
  const [worktree, setWorktree] = useState(true);

  useEffect(() => {
    if (open) {
      setCwd(defaultCwd);
    }
  }, [open, defaultCwd]);

  if (!open) return null;

  const canSubmit = !creating && title.trim().length > 0 && prompt.trim().length > 0 && cwd.trim().length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    await onCreate({
      title: title.trim(),
      prompt: prompt.trim(),
      cwd: cwd.trim(),
      sandbox,
      worktree,
    });
    setTitle('');
    setPrompt('');
    onClose();
  };

  return (
    <div className="crd-overlay" onClick={onClose}>
      <form
        className="crd-modal"
        role="dialog"
        aria-label="Launch new Codex pod"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="crd-modal-head">
          <div className="crd-modal-title">
            <BranchIcon className="crd-icon-sm" />
            <span>Launch Parallel Codex Pod</span>
          </div>
          <button type="button" className="crd-close-btn" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>

        <div className="crd-modal-body">
          <label className="crd-field">
            <span>Task title</span>
            <input
              className="crd-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Add rate-limiter middleware"
              autoFocus
            />
          </label>

          <label className="crd-field">
            <span>Working directory</span>
            <input
              className="crd-input crd-mono"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="/path/to/repo"
            />
          </label>

          <label className="crd-field">
            <span>Instructions for Dragon (Codex)</span>
            <textarea
              className="crd-textarea"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the goal, constraints, and test command to verify…"
            />
          </label>

          <div className="crd-modal-row">
            <label className="crd-field crd-field-inline">
              <span>Sandbox</span>
              <select
                className="crd-mode-select"
                value={sandbox}
                onChange={(e) => setSandbox(e.target.value as SandboxMode)}
              >
                <option value="workspace-write">workspace-write</option>
                <option value="read-only">read-only</option>
                <option value="danger-full-access">danger-full-access</option>
              </select>
            </label>

            <label className="crd-check-label">
              <input
                type="checkbox"
                checked={worktree}
                onChange={(e) => setWorktree(e.target.checked)}
              />
              <span>Isolate in Git worktree</span>
            </label>
          </div>
        </div>

        <div className="crd-modal-foot">
          <button type="button" className="crd-btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="crd-btn-primary" disabled={!canSubmit}>
            {creating ? 'Launching…' : 'Launch Pod'}
          </button>
        </div>
      </form>
    </div>
  );
};
