import React, { useMemo } from 'react';
import katex from 'katex';
import { Marked, type Token, type Tokens, type TokenizerAndRendererExtension } from 'marked';
import { CopyIcon } from './Icons.js';

export interface MarkdownTextProps {
  text: string;
  className?: string;
  onOpenLink?: (url: string) => void;
  onCopyCode?: (code: string) => void;
}

interface MathBlockToken {
  type: 'mathBlock';
  raw: string;
  text: string;
}

interface MathInlineToken {
  type: 'mathInline';
  raw: string;
  text: string;
  displayMode: boolean;
}

const mathBlockExtension: TokenizerAndRendererExtension = {
  name: 'mathBlock',
  level: 'block',
  start(src: string) {
    const m = src.match(/(?:^|\n)[ \t]{0,3}(?:\\\[|\$\$)/);
    return m?.index;
  },
  tokenizer(src: string): MathBlockToken | undefined {
    // Match \[ ... \] (single or multi-line)
    const bracketMatch = src.match(/^[ \t]{0,3}\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/);
    if (bracketMatch) {
      return {
        type: 'mathBlock',
        raw: bracketMatch[0],
        text: bracketMatch[1]!.trim(),
      };
    }

    // Match $$ ... $$ (single or multi-line)
    const dollarMatch = src.match(/^[ \t]{0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/);
    if (dollarMatch && dollarMatch[1]!.trim().length > 0) {
      return {
        type: 'mathBlock',
        raw: dollarMatch[0],
        text: dollarMatch[1]!.trim(),
      };
    }

    return undefined;
  },
};

const mathInlineExtension: TokenizerAndRendererExtension = {
  name: 'mathInline',
  level: 'inline',
  start(src: string) {
    const m = src.match(/\\\(|\\\[|\$/);
    return m?.index;
  },
  tokenizer(src: string): MathInlineToken | undefined {
    // Match \( ... \)
    const parenMatch = src.match(/^\\\(([\s\S]+?)\\\)/);
    if (parenMatch) {
      return {
        type: 'mathInline',
        raw: parenMatch[0],
        text: parenMatch[1]!.trim(),
        displayMode: false,
      };
    }

    // Match inline \[ ... \] inside a paragraph or list item
    const bracketMatch = src.match(/^\\\[([\s\S]+?)\\\]/);
    if (bracketMatch) {
      return {
        type: 'mathInline',
        raw: bracketMatch[0],
        text: bracketMatch[1]!.trim(),
        displayMode: true,
      };
    }

    // Match inline $$ ... $$
    const doubleDollar = src.match(/^\$\$([\s\S]+?)\$\$/);
    if (doubleDollar && doubleDollar[1]!.trim().length > 0) {
      return {
        type: 'mathInline',
        raw: doubleDollar[0],
        text: doubleDollar[1]!.trim(),
        displayMode: true,
      };
    }

    // Match inline $ ... $ while rejecting currency like "$100 to $250"
    if (src.startsWith('$') && !src.startsWith('$$')) {
      const singleDollar = src.match(/^\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/);
      if (singleDollar) {
        const inner = singleDollar[1]!;
        // Guard against accidental plain-prose currency spans like "$100 to $250"
        const looksLikeCurrencyRange = /^\d[\d,.]*\s+[a-zA-Z]/.test(inner) && !/[\\^_=+\-*/<>]/.test(inner);
        if (!looksLikeCurrencyRange) {
          return {
            type: 'mathInline',
            raw: singleDollar[0],
            text: inner.trim(),
            displayMode: false,
          };
        }
      }
    }

    return undefined;
  },
};

const mdParser = new Marked({
  gfm: true,
  breaks: true,
  extensions: [mathBlockExtension, mathInlineExtension],
});

const katexCache = new Map<string, string>();
const KATEX_CACHE_MAX = 400;

function renderKatexHtml(expr: string, displayMode: boolean): string {
  const key = `${displayMode ? 'D' : 'I'}:${expr}`;
  const cached = katexCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const rendered = katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      output: 'html',
    });
    if (katexCache.size >= KATEX_CACHE_MAX) {
      const oldest = katexCache.keys().next().value;
      if (oldest !== undefined) katexCache.delete(oldest);
    }
    katexCache.set(key, rendered);
    return rendered;
  } catch {
    return '';
  }
}

const MathNode: React.FC<{ expr: string; displayMode: boolean }> = ({ expr, displayMode }) => {
  const html = useMemo(() => renderKatexHtml(expr, displayMode), [expr, displayMode]);
  if (!html) {
    return <code className="crd-inline-code">{expr}</code>;
  }
  if (displayMode) {
    return (
      <div
        className="crd-math-block"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <span
      className="crd-math-inline"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

function isSafeHref(href: string | undefined): boolean {
  if (!href) return false;
  return /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
}

function renderInlineTokens(
  tokens: Token[] | undefined,
  keyPrefix: string,
  onOpenLink?: (url: string) => void,
): React.ReactNode[] {
  if (!tokens || tokens.length === 0) return [];
  const out: React.ReactNode[] = [];

  tokens.forEach((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.type) {
      case 'mathInline': {
        const t = tok as unknown as MathInlineToken;
        out.push(<MathNode key={key} expr={t.text} displayMode={t.displayMode} />);
        break;
      }
      case 'text': {
        const t = tok as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) {
          out.push(<React.Fragment key={key}>{renderInlineTokens(t.tokens, key, onOpenLink)}</React.Fragment>);
        } else {
          out.push(t.text);
        }
        break;
      }
      case 'strong': {
        const t = tok as Tokens.Strong;
        out.push(<strong key={key}>{renderInlineTokens(t.tokens, key, onOpenLink)}</strong>);
        break;
      }
      case 'em': {
        const t = tok as Tokens.Em;
        out.push(<em key={key}>{renderInlineTokens(t.tokens, key, onOpenLink)}</em>);
        break;
      }
      case 'del': {
        const t = tok as Tokens.Del;
        out.push(<del key={key}>{renderInlineTokens(t.tokens, key, onOpenLink)}</del>);
        break;
      }
      case 'codespan': {
        const t = tok as Tokens.Codespan;
        out.push(
          <code key={key} className="crd-inline-code">
            {t.text}
          </code>,
        );
        break;
      }
      case 'br': {
        out.push(<br key={key} />);
        break;
      }
      case 'escape': {
        const t = tok as Tokens.Escape;
        out.push(t.text);
        break;
      }
      case 'link': {
        const t = tok as Tokens.Link;
        const safe = isSafeHref(t.href);
        const label =
          t.tokens && t.tokens.length > 0
            ? renderInlineTokens(t.tokens, key, onOpenLink)
            : t.text || t.href;
        if (safe) {
          out.push(
            <a
              key={key}
              href={t.href}
              className="crd-md-link"
              title={t.title || t.href}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                if (onOpenLink) {
                  e.preventDefault();
                  onOpenLink(t.href);
                }
              }}
            >
              {label}
            </a>,
          );
        } else {
          out.push(<span key={key}>{label}</span>);
        }
        break;
      }
      case 'image': {
        const t = tok as Tokens.Image;
        out.push(
          <span key={key} className="crd-inline-code">
            {t.text || t.href}
          </span>,
        );
        break;
      }
      default: {
        if ('text' in tok && typeof tok.text === 'string') {
          out.push(tok.text);
        } else if ('raw' in tok && typeof tok.raw === 'string') {
          out.push(tok.raw);
        }
        break;
      }
    }
  });

  return out;
}

function renderBlockTokens(
  tokens: Token[],
  keyPrefix: string,
  onOpenLink?: (url: string) => void,
  onCopyCode?: (code: string) => void,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];

  tokens.forEach((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.type) {
      case 'space':
        break;
      case 'mathBlock': {
        const t = tok as unknown as MathBlockToken;
        out.push(<MathNode key={key} expr={t.text} displayMode={true} />);
        break;
      }
      case 'heading': {
        const t = tok as Tokens.Heading;
        const depth = Math.min(6, Math.max(1, t.depth));
        const Tag = `h${depth}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        out.push(
          <Tag key={key} className={`crd-md-h crd-md-h${depth}`}>
            {renderInlineTokens(t.tokens, key, onOpenLink)}
          </Tag>,
        );
        break;
      }
      case 'paragraph': {
        const t = tok as Tokens.Paragraph;
        out.push(
          <p key={key} className="crd-md-p">
            {renderInlineTokens(t.tokens, key, onOpenLink)}
          </p>,
        );
        break;
      }
      case 'text': {
        const t = tok as Tokens.Text;
        out.push(
          <span key={key} className="crd-md-text">
            {t.tokens ? renderInlineTokens(t.tokens, key, onOpenLink) : t.text}
          </span>,
        );
        break;
      }
      case 'code': {
        const t = tok as Tokens.Code;
        const lang = t.lang?.trim() || 'code';
        out.push(
          <div key={key} className="crd-code-block">
            <div className="crd-code-head">
              <span className="crd-code-lang">{lang}</span>
              {onCopyCode && (
                <button
                  type="button"
                  className="crd-copy-mini"
                  title="Copy code"
                  onClick={() => onCopyCode(t.text)}
                >
                  <CopyIcon />
                  <span>Copy</span>
                </button>
              )}
            </div>
            <pre className="crd-code-pre">{t.text}</pre>
          </div>,
        );
        break;
      }
      case 'blockquote': {
        const t = tok as Tokens.Blockquote;
        out.push(
          <blockquote key={key} className="crd-md-quote">
            {renderBlockTokens(t.tokens, key, onOpenLink, onCopyCode)}
          </blockquote>,
        );
        break;
      }
      case 'list': {
        const t = tok as Tokens.List;
        const ListTag = t.ordered ? 'ol' : 'ul';
        out.push(
          <ListTag
            key={key}
            start={t.ordered && typeof t.start === 'number' ? t.start : undefined}
            className={`crd-md-list ${t.ordered ? 'ordered' : 'unordered'}`}
          >
            {t.items.map((item, itemIdx) => {
              const itemKey = `${key}-li-${itemIdx}`;
              return (
                <li key={itemKey} className={item.task ? 'crd-md-task-item' : undefined}>
                  {item.task && (
                    <input
                      type="checkbox"
                      className="crd-md-checkbox"
                      checked={Boolean(item.checked)}
                      readOnly
                    />
                  )}
                  <div className="crd-md-li-body">
                    {renderBlockTokens(item.tokens, itemKey, onOpenLink, onCopyCode)}
                  </div>
                </li>
              );
            })}
          </ListTag>,
        );
        break;
      }
      case 'table': {
        const t = tok as Tokens.Table;
        out.push(
          <div key={key} className="crd-md-table-wrap">
            <table className="crd-md-table">
              <thead>
                <tr>
                  {t.header.map((cell, ci) => (
                    <th key={`${key}-th-${ci}`} style={{ textAlign: t.align[ci] ?? undefined }}>
                      {renderInlineTokens(cell.tokens, `${key}-th-${ci}`, onOpenLink)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.rows.map((row, ri) => (
                  <tr key={`${key}-tr-${ri}`}>
                    {row.map((cell, ci) => (
                      <td key={`${key}-td-${ri}-${ci}`} style={{ textAlign: t.align[ci] ?? undefined }}>
                        {renderInlineTokens(cell.tokens, `${key}-td-${ri}-${ci}`, onOpenLink)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        break;
      }
      case 'hr': {
        out.push(<hr key={key} className="crd-md-hr" />);
        break;
      }
      case 'html': {
        const t = tok as Tokens.HTML;
        if (t.text.trim()) {
          out.push(
            <pre key={key} className="crd-code-pre">
              {t.text.trim()}
            </pre>,
          );
        }
        break;
      }
      default: {
        if ('raw' in tok && typeof tok.raw === 'string' && tok.raw.trim()) {
          out.push(
            <p key={key} className="crd-md-p">
              {tok.raw.trim()}
            </p>,
          );
        }
        break;
      }
    }
  });

  return out;
}

const mdLexCache = new Map<string, Token[]>();
const MD_LEX_CACHE_MAX = 250;

function lexMarkdownCached(text: string): Token[] {
  const cached = mdLexCache.get(text);
  if (cached !== undefined) return cached;
  const normalized = text.replace(/\r\n/g, '\n');
  const tokens = mdParser.lexer(normalized);
  if (mdLexCache.size >= MD_LEX_CACHE_MAX) {
    const oldest = mdLexCache.keys().next().value;
    if (oldest !== undefined) mdLexCache.delete(oldest);
  }
  mdLexCache.set(text, tokens);
  return tokens;
}

export const MarkdownText: React.FC<MarkdownTextProps> = React.memo(
  ({ text, className, onOpenLink, onCopyCode }) => {
    const tokens = useMemo(() => lexMarkdownCached(text), [text]);

    return (
      <div className={`crd-md ${className ?? ''}`}>
        {renderBlockTokens(tokens, 'md', onOpenLink, onCopyCode)}
      </div>
    );
  },
  (prev, next) => prev.text === next.text && prev.className === next.className,
);

export interface ParsedDiffLine {
  index: number;
  kind: 'file' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export function parseDiffLines(diff: string): ParsedDiffLine[] {
  const rawLines = diff.split(/\r?\n/);
  const result: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;

  rawLines.forEach((line, index) => {
    if (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      result.push({ index, kind: 'file', text: line });
      return;
    }
    if (line.startsWith('@@')) {
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        oldNum = Number(m[1]);
        newNum = Number(m[2]);
      }
      result.push({ index, kind: 'hunk', text: line });
      return;
    }
    if (line.startsWith('+')) {
      result.push({ index, kind: 'add', text: line, newLine: newNum });
      newNum += 1;
      return;
    }
    if (line.startsWith('-')) {
      result.push({ index, kind: 'del', text: line, oldLine: oldNum });
      oldNum += 1;
      return;
    }
    result.push({ index, kind: 'ctx', text: line, oldLine: oldNum || undefined, newLine: newNum || undefined });
    if (oldNum > 0) oldNum += 1;
    if (newNum > 0) newNum += 1;
  });

  return result;
}

export const DiffView: React.FC<{ diff: string }> = ({ diff }) => {
  const lines = useMemo(() => parseDiffLines(diff), [diff]);
  return (
    <pre className="crd-diff-pre">
      {lines.map((line) => (
        <div key={line.index} className={`crd-diff-${line.kind}`}>
          {line.text || ' '}
        </div>
      ))}
    </pre>
  );
};
