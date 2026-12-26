# Cat Ride Dragon

An Antigravity MCP App plugin that gives you a live side-pane multi-agent control room when **Gemini (Cat)** orchestrates **Codex CLI (Dragon)** — combining [antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor)'s warm editorial chat/sidebar layout with [Orca](https://orca.dev/)-style parallel worktree pods, inline diff review, and live training/download progress bars with ETA.

## What It Does
- **Warm Editorial Chat & Sidebar UI (Light + Dark):** Project-grouped left sidebar with scope filters and search, right-aligned Antigravity dispatch bubbles, left-aligned terracotta-ringed Codex responses with expandable token/cache metrics, vertical terracotta execution dot-line trails, and elevated white final-answer cards with a terracotta accent notch.
- **Low-Width Side-Pane Adaptation:** Automatically collapses the sidebar below `720px` into a searchable compact session dropdown, wraps toolbar controls cleanly, scales cards/bubbles/composer/modals down to ~`280px` narrow Antigravity aux panes, and lets you collapse the progress tray to a single compact strip.
- **Live Training & Download Progress Bar with ETA:** Automatically parses `tqdm`, HuggingFace/wget/curl download bars, and PyTorch/RL `Epoch`/`Step` logs (`loss`, `reward`, `lr`, speed, elapsed time, and smoothed ETA) from Codex commands, **and** lets Gemini or the user track any training/download task directly via `dragon_ride(action="track_job")`, `dragon_progress`, or the side-pane **Progress** modal (with automatic live log-file tailing).
- **Default-Folded Thinking & Execution + Per-Message Folding:** Thinking (reasoning + intermediate updates) and Execution trails start folded so the **Final answer** stays prominent; long prompts/replies auto-clamp with one-click **Fold / Unfold** and bulk toolbar toggles.
- **Rich Rendered GFM Markdown & KaTeX Math:** Full GitHub-Flavored Markdown (headings, tables, nested/task lists, blockquotes, copyable code blocks, links) and inline/display LaTeX math (`\(...\)`, `\[...\]`, `$...$`, `$$...$$`).
- **Orca-Style Parallel Pods & Diff Review:** Dispatch isolated Git-worktree pods (`action: "dispatch_parallel"` or `+` New Pod), press `⌘K` / `Ctrl+K` for Quick Jump, inspect live `git diff` in **Review**, stage line-level `file:line` comments, and batch-send them back to **Dragon** or **Cat**.
- **Fast Background Codex Auto-Discovery:** Incrementally scans and live-tails `~/.codex/sessions/` (including runs started via `run_command` or a terminal) with two-tier head/tail summary caching, and resumes them directly with **Tell Dragon**.
- **Dual Steering Controls:** **Tell Cat** (messages Gemini), **Tell Dragon** (`Queue` or `Interrupt` directly to Codex, surfaced to Gemini via `userInterventions`), and **Stop**.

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
