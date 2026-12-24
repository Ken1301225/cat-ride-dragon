# Cat Ride Dragon

An Antigravity MCP App plugin inspired by [Orca](https://orca.dev/) that gives you a live side-pane multi-agent control room when **Gemini (Cat)** orchestrates **Codex CLI (Dragon)**.

## What It Does
- **Orca-Style Parallel Pods & Worktree Isolation:** Dispatch one or multiple isolated Codex pods (`action: "dispatch_parallel"` or the side pane's **`+` New Pod** launcher) on separate Git worktrees, switch pods in the top Pod Rail, or press **`⌘K` / `Ctrl+K`** to open the instant **Jump Palette**.
- **Auto-Discovers Background Codex Sessions:** Automatically scans and live-tails `~/.codex/sessions/` (including runs started via `run_command` or a terminal), and seamlessly resumes them when you use **Tell Dragon**.
- **Rich Rendered GFM Dialogue:** Full GitHub-Flavored Markdown rendering (headings, tables, nested/task lists, blockquotes, syntax-labeled code blocks with copy, clickable links) for Cat ↔ Dragon conversations and intermediate Dragon commentary.
- **Orca-Style Diff Review & Inline Comments:** Inspect live `git diff` (or trace diffs) in the **Review** tab, click `+` on any diff line to stage inline `file:line` review comments, and batch-send them straight back to **Dragon** or **Cat** for a corrective pass.
- **Dual Steering Controls:** **Tell Cat** (messages Gemini), **Tell Dragon** (`Queue` or `Interrupt & redirect` directly to Codex, surfaced to Gemini via `userInterventions`), and **Stop**.

## Install from Source

Requires Node.js 20+ and `codex` CLI installed and authenticated.

```bash
git clone https://github.com/Ken1301225/cat-ride-dragon.git cat-ride-dragon
cd cat-ride-dragon
npm install
npm run install:plugin
```

`npm run install:plugin` builds the bundled MCP server + single-file side-pane UI and installs the plugin to `~/.gemini/config/plugins/cat-ride-dragon` (or `%USERPROFILE%\.gemini\config\plugins\cat-ride-dragon` on Windows).

## Development

```bash
npm run typecheck
npm test
npm run install:plugin
```
