import React from 'react';

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0]!;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`c-${key++}`} className="crd-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`b-${key++}`}>{token.slice(2, -2)}</strong>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export const MarkdownText: React.FC<{ text: string; className?: string }> = ({ text, className }) => {
  const blocks: React.ReactNode[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let blockKey = 0;

  const pushProse = (chunk: string) => {
    const lines = chunk.split(/\r?\n/);
    let listItems: string[] = [];

    const flushList = () => {
      if (listItems.length === 0) return;
      blocks.push(
        <ul key={`ul-${blockKey++}`} className="crd-md-list">
          {listItems.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      listItems = [];
    };

    for (const line of lines) {
      const bulletMatch = line.match(/^\s*[-*]\s+(.*)$/);
      if (bulletMatch) {
        listItems.push(bulletMatch[1]!);
        continue;
      }
      flushList();
      if (line.trim().length === 0) continue;
      blocks.push(
        <p key={`p-${blockKey++}`} className="crd-md-p">
          {renderInline(line)}
        </p>,
      );
    }
    flushList();
  };

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > cursor) {
      pushProse(text.slice(cursor, match.index));
    }
    const lang = match[1]?.trim();
    const code = match[2] ?? '';
    blocks.push(
      <div key={`code-${blockKey++}`} className="crd-code-block">
        {lang && <div className="crd-code-lang">{lang}</div>}
        <pre className="crd-code-pre">{code.replace(/\n$/, '')}</pre>
      </div>,
    );
    cursor = match.index + match[0]!.length;
  }

  if (cursor < text.length) {
    pushProse(text.slice(cursor));
  }

  return <div className={`crd-md ${className ?? ''}`}>{blocks}</div>;
};

export const DiffView: React.FC<{ diff: string }> = ({ diff }) => {
  const lines = diff.split(/\r?\n/);
  return (
    <pre className="crd-diff-pre">
      {lines.map((line, i) => {
        let cls = 'crd-diff-ctx';
        if (line.startsWith('--- ') || line.startsWith('+++ ')) cls = 'crd-diff-file';
        else if (line.startsWith('@@')) cls = 'crd-diff-hunk';
        else if (line.startsWith('+')) cls = 'crd-diff-add';
        else if (line.startsWith('-')) cls = 'crd-diff-del';
        return (
          <div key={i} className={cls}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
};
