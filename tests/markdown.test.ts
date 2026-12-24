import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownText } from '../src/ui/components/MarkdownText.js';

describe('MarkdownText GFM rendering', () => {
  it('renders headings, bold, italic, strikethrough, inline code, and links without leaking raw markers', () => {
    const md = [
      '### 临时关闭当前代理',
      '',
      'Use **WSL2** with *clean* ~~old~~ `http://127.0.0.1:7897` and [Orca](https://orca.dev/).',
    ].join('\n');

    const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }));

    expect(html).toContain('<h3');
    expect(html).toContain('临时关闭当前代理');
    expect(html).not.toContain('### 临时关闭当前代理');
    expect(html).toContain('<strong>WSL2</strong>');
    expect(html).toContain('<em>clean</em>');
    expect(html).toContain('<del>old</del>');
    expect(html).toContain('<code');
    expect(html).toContain('http://127.0.0.1:7897');
    expect(html).toContain('<a ');
    expect(html).toContain('Orca');
  });

  it('renders nested lists, ordered lists, task lists, blockquotes, and GFM tables', () => {
    const md = [
      '- Parent item',
      '  - `child-a.ts`',
      '  - `child-b.ts`',
      '',
      '1. First step',
      '2. Second step',
      '',
      '- [x] Completed check',
      '- [ ] Pending check',
      '',
      '> Important note for Cat',
      '',
      '| File | Status |',
      '| --- | --- |',
      '| `auth.ts` | Updated |',
    ].join('\n');

    const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }));

    expect(html).toContain('<ul');
    expect(html).toContain('<ol');
    expect(html).toContain('child-a.ts');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('<blockquote');
    expect(html).toContain('<table');
    expect(html).toContain('<th');
    expect(html).toContain('<td');
    expect(html).toContain('Updated');
  });

  it('renders fenced code blocks with CRLF line endings and language labels', () => {
    const md = 'Run this:\r\n\r\n```bash\r\nunset HTTP_PROXY\r\n```\r\n';
    const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }));

    expect(html).toContain('bash');
    expect(html).toContain('unset HTTP_PROXY');
    expect(html).not.toContain('```bash');
  });

  it('renders inline and display LaTeX math (\\(...\\), \\[...\\], $...$, $$...$$) via KaTeX without turning = into a heading', () => {
    const md = [
      '- \\(q\\), gate, and raw head.',
      '- \\(Q_1^-\\), \\(Q_2^-\\), their minimum.',
      '',
      'Finally, evaluate a counterfactual crossed diagnostic,',
      '',
      '\\[',
      '\\Delta_{ij}',
      '=',
      '\\gamma q_i(s,a)',
      '\\mathbb E[V_j(s\')],',
      '\\]',
      '',
      'with \\(i,j\\in\\{\\mathrm{raw},\\mathrm{gated}\\}\\).',
      '',
      'Inline dollar math: $x^2 + y^2 = z^2$ and block:',
      '',
      '$$\\sum_{i=1}^n x_i$$',
    ].join('\n');

    const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }));

    expect(html).toContain('katex');
    expect(html).toContain('katex-display');
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('<h2');
    expect(html).not.toContain('\\Delta_{ij}');
    expect(html).not.toContain('\\mathrm{raw}');
    expect(html).not.toContain('(Q_1^-)');
  });

  it('does not misparse currency amounts or shell variables in code as LaTeX math', () => {
    const md = 'Budget is $100 to $250, and run `echo $HOME` or:\n\n```bash\necho $PATH\n```';
    const html = renderToStaticMarkup(React.createElement(MarkdownText, { text: md }));

    expect(html).not.toContain('class="katex"');
    expect(html).toContain('$100 to $250');
    expect(html).toContain('echo $HOME');
    expect(html).toContain('echo $PATH');
  });
});
