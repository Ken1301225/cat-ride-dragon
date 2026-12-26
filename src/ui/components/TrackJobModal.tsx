import React, { useState } from 'react';
import type { JobKind } from '../../shared/types.js';
import { CloseIcon, GaugeIcon } from './Icons.js';

interface TrackJobModalProps {
  open: boolean;
  defaultCwd: string;
  submitting: boolean;
  onClose: () => void;
  onTrack: (params: {
    title: string;
    kind: JobKind;
    logPath?: string;
    total?: number;
    unit?: string;
  }) => Promise<void>;
}

export const TrackJobModal: React.FC<TrackJobModalProps> = ({
  open,
  defaultCwd,
  submitting,
  onClose,
  onTrack,
}) => {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<JobKind>('training');
  const [logPath, setLogPath] = useState('');
  const [total, setTotal] = useState('');
  const [unit, setUnit] = useState('step');

  if (!open) return null;

  const canSubmit = !submitting && title.trim().length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const parsedTotal = total.trim() ? Number(total.trim()) : undefined;
    await onTrack({
      title: title.trim(),
      kind,
      logPath: logPath.trim() || undefined,
      total: parsedTotal && Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : undefined,
      unit: unit.trim() || undefined,
    });
    setTitle('');
    setLogPath('');
    setTotal('');
    onClose();
  };

  return (
    <div className="crd-overlay" onClick={onClose}>
      <form
        className="crd-modal"
        role="dialog"
        aria-label="Track training or download progress"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="crd-modal-head">
          <div className="crd-modal-title">
            <GaugeIcon className="crd-icon-sm" />
            <span>Track Training / Download Progress</span>
          </div>
          <button type="button" className="crd-close-btn" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>

        <div className="crd-modal-body">
          <label className="crd-field">
            <span>Job title</span>
            <input
              className="crd-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. PPO Policy Training or Download Llama Weights"
              autoFocus
            />
          </label>

          <div className="crd-modal-row">
            <label className="crd-field crd-field-inline">
              <span>Kind</span>
              <select
                className="crd-mode-select"
                value={kind}
                onChange={(e) => {
                  const next = e.target.value as JobKind;
                  setKind(next);
                  if (next === 'download') setUnit('MB');
                  else if (next === 'training') setUnit('step');
                }}
              >
                <option value="training">Training</option>
                <option value="download">Download</option>
                <option value="build">Build</option>
                <option value="generic">Task</option>
              </select>
            </label>

            <label className="crd-field crd-field-inline">
              <span>Total</span>
              <input
                className="crd-input crd-input-sm"
                type="number"
                min="1"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                placeholder="auto"
              />
            </label>

            <label className="crd-field crd-field-inline">
              <span>Unit</span>
              <input
                className="crd-input crd-input-sm"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="step"
              />
            </label>
          </div>

          <label className="crd-field">
            <span>Log file path to auto-tail (optional — parses tqdm, Epoch/Step, wget/curl &amp; ETA)</span>
            <input
              className="crd-input crd-mono"
              value={logPath}
              onChange={(e) => setLogPath(e.target.value)}
              placeholder={`${defaultCwd.replace(/\/$/, '')}/train.log`}
            />
          </label>
        </div>

        <div className="crd-modal-foot">
          <button type="button" className="crd-btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="crd-btn-primary" disabled={!canSubmit}>
            {submitting ? 'Adding…' : 'Start Tracking'}
          </button>
        </div>
      </form>
    </div>
  );
};
