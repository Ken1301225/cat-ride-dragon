import React, { useState } from 'react';
import type { QueueMode } from '../../shared/types.js';
import { CatIcon, DragonIcon } from './Icons.js';

export type ComposerTarget = 'cat' | 'dragon';

interface ComposerProps {
  hasActiveRun: boolean;
  isExternal: boolean;
  isRunning: boolean;
  canTellCat: boolean;
  sending: boolean;
  onSendCat: (message: string) => Promise<void>;
  onSendDragon: (message: string, mode: QueueMode) => Promise<void>;
}

export const Composer: React.FC<ComposerProps> = ({
  hasActiveRun,
  isExternal,
  isRunning,
  canTellCat,
  sending,
  onSendCat,
  onSendDragon,
}) => {
  const [target, setTarget] = useState<ComposerTarget>(canTellCat ? 'cat' : 'dragon');
  const [mode, setMode] = useState<QueueMode>('queue');
  const [text, setText] = useState('');

  const effectiveTarget: ComposerTarget = target === 'cat' && !canTellCat ? 'dragon' : target;
  const canSubmit =
    !sending &&
    text.trim().length > 0 &&
    (effectiveTarget === 'cat' ? canTellCat : hasActiveRun);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const msg = text.trim();
    setText('');
    if (effectiveTarget === 'cat') {
      await onSendCat(msg);
    } else {
      await onSendDragon(msg, mode);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <div className="crd-composer">
      <div className="crd-composer-controls">
        <div className="crd-target-toggle" role="tablist" aria-label="Message target">
          <button
            type="button"
            className={`crd-target-btn ${effectiveTarget === 'cat' ? 'active cat' : ''}`}
            disabled={!canTellCat}
            title={canTellCat ? 'Send steering guidance to Gemini (Cat)' : 'Unavailable in global view'}
            onClick={() => setTarget('cat')}
          >
            <CatIcon className="crd-icon-xs" />
            <span>Tell Cat</span>
          </button>
          <button
            type="button"
            className={`crd-target-btn ${effectiveTarget === 'dragon' ? 'active dragon' : ''}`}
            disabled={!hasActiveRun}
            title={
              hasActiveRun
                ? isExternal
                  ? 'Resume this background Codex session with a direct order'
                  : 'Send a direct instruction to Codex (Dragon)'
                : 'Start or select a run first'
            }
            onClick={() => setTarget('dragon')}
          >
            <DragonIcon className="crd-icon-xs" />
            <span>Tell Dragon</span>
          </button>
        </div>

        {effectiveTarget === 'dragon' && isRunning && !isExternal ? (
          <select
            className="crd-mode-select"
            aria-label="Mid-turn delivery mode"
            value={mode}
            onChange={(e) => setMode(e.target.value as QueueMode)}
          >
            <option value="queue">Queue next</option>
            <option value="interrupt">Interrupt now</option>
          </select>
        ) : (
          <span className="crd-composer-hint">
            {effectiveTarget === 'dragon' && isExternal
              ? 'Resumes session'
              : '↵ send · ⇧↵ newline'}
          </span>
        )}
      </div>

      <div className="crd-input-row">
        <textarea
          className="crd-textarea"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            effectiveTarget === 'cat'
              ? 'Guide Gemini (Cat) on how to steer Codex…'
              : hasActiveRun
                ? isExternal
                  ? 'Send a direct follow-up to resume this background Codex session…'
                  : isRunning
                    ? `Direct order for Codex (${mode === 'queue' ? 'queued' : 'interrupts now'})…`
                    : 'Tell Codex (Dragon) what to do next…'
                : 'Ask Gemini to dispatch a Codex task first…'
          }
        />
        <button
          type="button"
          className={`crd-send-btn ${effectiveTarget}`}
          disabled={!canSubmit}
          onClick={() => void handleSubmit()}
        >
          {sending ? '…' : 'Send'}
        </button>
      </div>
    </div>
  );
};
