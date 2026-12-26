import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownText } from '../src/ui/components/MarkdownText.js';
import { JobProgressTray, ProgressCard } from '../src/ui/components/ProgressCard.js';
import { Sidebar, groupRunsIntoFolders } from '../src/ui/components/Sidebar.js';
import { TurnCard, isLongMessage } from '../src/ui/components/TurnCard.js';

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

  it('auto-clamps long messages in TurnCard and renders Fold/Unfold controls', () => {
    const longPrompt = Array.from({ length: 16 }, (_, i) => `Line ${i + 1}: detailed requirements paragraph`).join('\n');
    expect(isLongMessage(longPrompt)).toBe(true);

    const html = renderToStaticMarkup(
      React.createElement(TurnCard, {
        turn: {
          id: 'turn-1',
          index: 1,
          sender: 'cat',
          prompt: longPrompt,
          status: 'completed',
          createdAt: '2026-12-23T00:00:00.000Z',
          finalReply: 'Short reply.',
          filesTouched: [],
          events: [],
          seenByCat: true,
        },
        isLatest: true,
        nowMs: Date.now(),
        onOpenFile: () => {},
        onOpenLink: () => {},
        onCopyText: () => {},
      }),
    );

    expect(html).toContain('is-clamped');
    expect(html).toContain('Unfold full message (16 lines)');
    expect(html).toContain('▾ Fold');
  });

  it('folds thinking (reasoning + commentary) and execution by default while preserving the final answer', () => {
    const html = renderToStaticMarkup(
      React.createElement(TurnCard, {
        turn: {
          id: 'turn-2',
          index: 2,
          sender: 'cat',
          prompt: 'Check proxy config',
          status: 'running',
          createdAt: '2026-12-23T00:00:00.000Z',
          finalReply: 'Final answer: WSL2 routes via port 7897.',
          filesTouched: [],
          events: [
            {
              seq: 1,
              turnId: 'turn-2',
              ts: '2026-12-23T00:00:01.000Z',
              kind: 'reasoning',
              summary: 'Inspecting zshrc proxy variables',
              detail: 'SECRET_REASONING_BODY',
            },
            {
              seq: 2,
              turnId: 'turn-2',
              ts: '2026-12-23T00:00:02.000Z',
              kind: 'agent_message',
              summary: 'Checking proxy settings now…',
              detail: 'INTERMEDIATE_COMMENTARY_BODY',
            },
            {
              seq: 3,
              turnId: 'turn-2',
              ts: '2026-12-23T00:00:03.000Z',
              kind: 'command',
              command: 'env | grep -i proxy',
              summary: 'env | grep -i proxy (exit 0)',
              exitCode: 0,
              status: 'completed',
              detail: 'HTTP_PROXY=http://127.0.0.1:7897',
            },
          ],
          seenByCat: true,
        },
        isLatest: true,
        nowMs: Date.now(),
        onOpenFile: () => {},
        onOpenLink: () => {},
        onCopyText: () => {},
      }),
    );

    // Final answer is preserved visibly
    expect(html).toContain('Final answer: WSL2 routes via port 7897.');
    // Thinking & Execution drawers exist as folded toggles
    expect(html).toContain('Thinking');
    expect(html).toContain('Execution');
    // Neither thinking content nor execution command body is expanded by default
    expect(html).not.toContain('SECRET_REASONING_BODY');
    expect(html).not.toContain('INTERMEDIATE_COMMENTARY_BODY');
    expect(html).not.toContain('env | grep -i proxy');
  });

  it('renders ProgressCard and JobProgressTray with percentage, fraction, rate, ETA, and ML metrics', () => {
    const html = renderToStaticMarkup(
      React.createElement(ProgressCard, {
        title: 'PPO Policy Training',
        kind: 'training',
        status: 'running',
        progress: {
          percent: 64.5,
          current: 645,
          total: 1000,
          unit: 'step',
          stage: 'Epoch 4/10',
          rateText: '3.6 it/s',
          elapsedSeconds: 180,
          etaSeconds: 98,
          metrics: { loss: '0.142', reward: '+18.4' },
          updatedAt: '2026-12-26T00:00:00.000Z',
        },
      }),
    );

    expect(html).toContain('Training');
    expect(html).toContain('PPO Policy Training');
    expect(html).toContain('Epoch 4/10');
    expect(html).toContain('64.5%');
    expect(html).toContain('645 / 1,000 step');
    expect(html).toContain('3.6 it/s');
    expect(html).toContain('Elapsed 3m 00s');
    expect(html).toContain('ETA ~1m 38s left');
    expect(html).toContain('loss');
    expect(html).toContain('0.142');
    expect(html).toContain('reward');
    expect(html).toContain('+18.4');

    const trayHtml = renderToStaticMarkup(
      React.createElement(JobProgressTray, {
        jobs: [
          {
            id: 'job-1',
            title: 'Download Weights',
            kind: 'download',
            status: 'running',
            startedAt: '2026-12-26T00:00:00.000Z',
            updatedAt: '2026-12-26T00:00:10.000Z',
            progress: {
              percent: 50,
              current: 2.1,
              total: 4.2,
              unit: 'GB',
              rateText: '45.2 MB/s',
              etaSeconds: 46,
              updatedAt: '2026-12-26T00:00:10.000Z',
            },
          },
        ],
        onDismissJob: () => {},
      }),
    );

    expect(trayHtml).toContain('1 tracked job');
    expect(trayHtml).toContain('Download Weights');
    expect(trayHtml).toContain('50%');
    expect(trayHtml).toContain('~46s left');
  });

  it('gives every rendered SVG icon in TurnCard explicit width and height attributes so no icon can expand unbounded', () => {
    const html = renderToStaticMarkup(
      React.createElement(TurnCard, {
        turn: {
          id: 'turn-3',
          index: 3,
          sender: 'cat',
          prompt: 'Fix latex config',
          status: 'completed',
          createdAt: '2026-12-26T00:00:00.000Z',
          finalReply: 'Updated the config file cleanly.',
          filesTouched: [
            {
              path: '/tmp/nvim-latex-fix/test.lua',
              displayPath: 'test.lua',
              action: 'modified',
              additions: 3,
              deletions: 2,
            },
          ],
          events: [],
          seenByCat: true,
        },
        isLatest: true,
        nowMs: Date.now(),
        onOpenFile: () => {},
        onOpenLink: () => {},
        onCopyText: () => {},
      }),
    );

    const svgTags = html.match(/<svg\b[^>]*>/g) ?? [];
    expect(svgTags.length).toBeGreaterThanOrEqual(3);
    for (const tag of svgTags) {
      expect(tag).toMatch(/\bwidth="\d+"/);
      expect(tag).toMatch(/\bheight="\d+"/);
    }
    expect(html).toContain('class="touched-open-ic" width="12" height="12"');
  });

  it('groups sessions in the same chat into a single folder and removes the top scope dropdown from Sidebar', () => {
    const runs = [
      {
        id: 'run-1',
        conversationId: 'chat-A',
        source: 'managed' as const,
        executor: 'codex' as const,
        title: 'Run and monitor Track 2',
        cwd: '/work/SpecFidelity-Bench',
        sandbox: 'workspace-write' as const,
        status: 'running' as const,
        createdAt: '2026-12-26T04:00:00.000Z',
        updatedAt: '2026-12-26T04:25:00.000Z',
        turnCount: 3,
        filesTouchedCount: 2,
        lastSeq: 10,
      },
      {
        id: 'run-2',
        conversationId: 'chat-A',
        source: 'managed' as const,
        executor: 'codex' as const,
        title: 'Adversarial audit',
        cwd: '/work/SpecFidelity-Bench',
        sandbox: 'read-only' as const,
        status: 'idle' as const,
        createdAt: '2026-12-26T00:40:00.000Z',
        updatedAt: '2026-12-26T00:45:00.000Z',
        turnCount: 1,
        filesTouchedCount: 0,
        lastSeq: 4,
      },
      {
        id: 'ext-1',
        source: 'external' as const,
        executor: 'codex' as const,
        title: 'Background overleaf task',
        cwd: '/work/overleaf',
        sandbox: 'workspace-write' as const,
        status: 'idle' as const,
        createdAt: '2026-12-25T10:00:00.000Z',
        updatedAt: '2026-12-25T10:05:00.000Z',
        turnCount: 2,
        filesTouchedCount: 1,
        lastSeq: 6,
      },
    ];

    const folders = groupRunsIntoFolders(runs, 'chat-A');
    expect(folders).toHaveLength(2);
    expect(folders[0]!.kind).toBe('current-chat');
    expect(folders[0]!.label).toBe('Current Chat · SpecFidelity-Bench');
    expect(folders[0]!.runs.map((r) => r.id)).toEqual(['run-1', 'run-2']);
    expect(folders[1]!.kind).toBe('project');
    expect(folders[1]!.label).toBe('overleaf');

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(Sidebar, {
        runs,
        activeRunId: 'run-1',
        conversationId: 'chat-A',
        onSelectRun: () => {},
        onNewPod: () => {},
        onOpenPalette: () => {},
      }),
    );

    expect(sidebarHtml).not.toContain('<select');
    expect(sidebarHtml).toContain('Current Chat · SpecFidelity-Bench');
    expect(sidebarHtml).toContain('overleaf');
  });
});
