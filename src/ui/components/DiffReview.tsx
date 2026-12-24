import React, { useMemo, useState } from 'react';
import type { DiffFileEntry, FileTouch, RunDiffResponse } from '../../shared/types.js';
import { CommentIcon, OpenFileIcon, PlusIcon, RefreshIcon } from './Icons.js';
import { parseDiffLines } from './MarkdownText.js';

export interface DiffAnnotation {
  id: string;
  file: string;
  lineNumber: number;
  linePreview: string;
  comment: string;
}

interface DiffReviewProps {
  diffData: RunDiffResponse | null;
  loading: boolean;
  canTellCat: boolean;
  sending: boolean;
  onRefresh: () => void;
  onOpenFile: (file: FileTouch) => void;
  onSendReviewToDragon: (formattedPrompt: string) => Promise<void>;
  onSendReviewToCat: (formattedPrompt: string) => Promise<void>;
}

function formatAnnotationsPrompt(annotations: DiffAnnotation[]): string {
  const lines = [
    'Please address the following inline diff review comments:',
    '',
    ...annotations.map(
      (a, i) =>
        `${i + 1}. \`${a.file}:L${a.lineNumber}\` (\`${a.linePreview.trim().slice(0, 80)}\`)\n   - ${a.comment}`,
    ),
  ];
  return lines.join('\n');
}

export const DiffReview: React.FC<DiffReviewProps> = ({
  diffData,
  loading,
  canTellCat,
  sending,
  onRefresh,
  onOpenFile,
  onSendReviewToDragon,
  onSendReviewToCat,
}) => {
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [activeDraftKey, setActiveDraftKey] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [annotations, setAnnotations] = useState<DiffAnnotation[]>([]);

  const files = diffData?.files ?? [];

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of files) {
      additions += f.additions;
      deletions += f.deletions;
    }
    return { additions, deletions };
  }, [files]);

  const toggleFile = (filePath: string) => {
    setCollapsedFiles((prev) => ({ ...prev, [filePath]: !prev[filePath] }));
  };

  const openDraft = (file: DiffFileEntry, lineKey: string) => {
    setActiveDraftKey(lineKey);
    setDraftText('');
  };

  const commitAnnotation = (file: DiffFileEntry, lineNumber: number, linePreview: string) => {
    const comment = draftText.trim();
    if (!comment) return;
    setAnnotations((prev) => [
      ...prev,
      {
        id: `${file.displayPath}-${lineNumber}-${Date.now()}`,
        file: file.displayPath,
        lineNumber,
        linePreview,
        comment,
      },
    ]);
    setDraftText('');
    setActiveDraftKey(null);
  };

  const removeAnnotation = (id: string) => {
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
  };

  const handleDispatch = async (target: 'dragon' | 'cat') => {
    if (annotations.length === 0) return;
    const prompt = formatAnnotationsPrompt(annotations);
    if (target === 'dragon') {
      await onSendReviewToDragon(prompt);
    } else {
      await onSendReviewToCat(prompt);
    }
    setAnnotations([]);
  };

  return (
    <div className="crd-review">
      <div className="crd-review-top">
        <div className="crd-review-summary">
          <span>
            {files.length} changed file{files.length === 1 ? '' : 's'}
          </span>
          {(totals.additions > 0 || totals.deletions > 0) && (
            <span className="crd-diff-nums">
              <span className="add">+{totals.additions}</span>
              <span className="del">-{totals.deletions}</span>
            </span>
          )}
          {diffData?.gitBranch && <span className="crd-meta-chip">{diffData.gitBranch}</span>}
        </div>
        <button
          type="button"
          className={`crd-copy-mini ${loading ? 'spinning' : ''}`}
          onClick={onRefresh}
        >
          <RefreshIcon className="crd-icon-xs" />
          <span>{loading ? 'Loading…' : 'Refresh diff'}</span>
        </button>
      </div>

      {annotations.length > 0 && (
        <div className="crd-review-bar">
          <span className="crd-review-count">
            <CommentIcon />
            <span>
              {annotations.length} inline comment{annotations.length === 1 ? '' : 's'} staged
            </span>
          </span>
          <div className="crd-review-actions">
            {canTellCat && (
              <button
                type="button"
                className="crd-btn-ghost crd-btn-sm"
                disabled={sending}
                onClick={() => void handleDispatch('cat')}
              >
                Send → Cat
              </button>
            )}
            <button
              type="button"
              className="crd-btn-primary crd-btn-sm"
              disabled={sending}
              onClick={() => void handleDispatch('dragon')}
            >
              Send → Dragon
            </button>
          </div>
        </div>
      )}

      {files.length === 0 ? (
        <div className="crd-empty">
          <p>{loading ? 'Reading repository diff…' : 'No uncommitted or recorded file changes yet.'}</p>
        </div>
      ) : (
        <div className="crd-review-files">
          {files.map((file) => {
            const collapsed = Boolean(collapsedFiles[file.path]);
            const parsedLines = parseDiffLines(file.diff);

            return (
              <section key={file.path} className="crd-diff-card">
                <div className="crd-diff-card-head">
                  <button
                    type="button"
                    className="crd-diff-card-toggle"
                    onClick={() => toggleFile(file.path)}
                  >
                    <span className="crd-caret">{collapsed ? '▸' : '▾'}</span>
                    <span className={`crd-file-action ${file.action}`}>
                      {file.action === 'created' ? 'A' : file.action === 'deleted' ? 'D' : 'M'}
                    </span>
                    <span className="crd-diff-card-path">{file.displayPath}</span>
                  </button>
                  <div className="crd-diff-card-right">
                    <span className="crd-diff-nums">
                      {file.additions > 0 && <span className="add">+{file.additions}</span>}
                      {file.deletions > 0 && <span className="del">-{file.deletions}</span>}
                    </span>
                    <button
                      type="button"
                      className="crd-copy-mini"
                      title={`Open ${file.path} in Antigravity`}
                      onClick={() =>
                        onOpenFile({
                          path: file.path,
                          displayPath: file.displayPath,
                          action: file.action,
                          additions: file.additions,
                          deletions: file.deletions,
                        })
                      }
                    >
                      <OpenFileIcon />
                    </button>
                  </div>
                </div>

                {!collapsed &&
                  (parsedLines.length === 0 || !file.diff.trim() ? (
                    <div className="crd-diff-empty">No textual diff captured for this file.</div>
                  ) : (
                    <div className="crd-diff-table">
                      {parsedLines.map((line) => {
                        const lineNum = line.newLine ?? line.oldLine;
                        const commentable =
                          lineNum !== undefined && (line.kind === 'add' || line.kind === 'del' || line.kind === 'ctx');
                        const lineKey = `${file.path}:${line.index}`;
                        const lineAnnotations = commentable
                          ? annotations.filter(
                              (a) => a.file === file.displayPath && a.lineNumber === lineNum,
                            )
                          : [];

                        return (
                          <React.Fragment key={line.index}>
                            <div className={`crd-diff-row kind-${line.kind}`}>
                              <span className="crd-diff-gutter">
                                {commentable && (
                                  <button
                                    type="button"
                                    className="crd-line-comment-btn"
                                    title={`Comment on ${file.displayPath}:L${lineNum}`}
                                    onClick={() => openDraft(file, lineKey)}
                                  >
                                    <PlusIcon />
                                  </button>
                                )}
                                <span className="crd-diff-ln">{lineNum ?? ''}</span>
                              </span>
                              <span className="crd-diff-code">{line.text || ' '}</span>
                            </div>

                            {lineAnnotations.map((ann) => (
                              <div key={ann.id} className="crd-annotation-chip">
                                <span className="crd-annotation-loc">L{ann.lineNumber}</span>
                                <span className="crd-annotation-body">{ann.comment}</span>
                                <button
                                  type="button"
                                  className="crd-annotation-del"
                                  onClick={() => removeAnnotation(ann.id)}
                                  title="Remove comment"
                                >
                                  ×
                                </button>
                              </div>
                            ))}

                            {activeDraftKey === lineKey && lineNum !== undefined && (
                              <div className="crd-annotation-draft">
                                <input
                                  className="crd-input"
                                  value={draftText}
                                  onChange={(e) => setDraftText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitAnnotation(file, lineNum, line.text);
                                    } else if (e.key === 'Escape') {
                                      setActiveDraftKey(null);
                                    }
                                  }}
                                  placeholder={`Review note for ${file.displayPath}:L${lineNum}… (Enter to stage)`}
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  className="crd-btn-primary crd-btn-sm"
                                  onClick={() => commitAnnotation(file, lineNum, line.text)}
                                >
                                  Stage
                                </button>
                                <button
                                  type="button"
                                  className="crd-btn-ghost crd-btn-sm"
                                  onClick={() => setActiveDraftKey(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  ))}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
