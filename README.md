# Cat Ride Dragon

An Antigravity MCP App plugin that gives you live side-pane visibility and steering controls when **Gemini (Cat)** orchestrates **Codex CLI (Dragon)**.

## What It Does
- **Replaces opaque background lines** with a live **Unified Turn Timeline** in Antigravity's side pane.
- **Streams real-time Codex activity** via `codex exec --json` and multi-turn `codex exec resume`: reasoning, shell commands + collapsible output, touched files, errors, and token usage.
- **Click-to-open files:** Click any modified file pill to open it in Antigravity's side pane.
- **Dual steering controls:**
  - **Tell Cat** — sends steering guidance to Gemini in the active conversation.
  - **Tell Dragon** — sends a direct instruction to Codex (`Queue` or `Interrupt & redirect`), logged in the timeline and surfaced to Gemini on its next check-in so Cat and Dragon never fall out of sync.
  - **Stop** — cleanly stops a runaway Codex turn.

## Development

```bash
npm install
npm run typecheck
npm test
npm run install:plugin
```
