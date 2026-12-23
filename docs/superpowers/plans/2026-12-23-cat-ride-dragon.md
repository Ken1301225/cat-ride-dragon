# Cat Ride Dragon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and install the `cat-ride-dragon` Antigravity plugin — a Node.js MCP server + single-file React MCP App side pane that lets Gemini (Cat) orchestrate Codex CLI (Dragon) with live JSONL trace visibility, Cat ↔ Dragon timeline, clickable touched files, Stop/Kill, Tell Cat, and direct Tell Dragon controls.

**Architecture:** A bundled Node.js MCP server (`dist/server.mjs`) owns Codex child processes via a clean `ExecutorAdapter` boundary (`CodexAdapter` running `codex exec --json` and `codex exec resume <session_id> --json`), persists runs/events to `${PLUGIN_DATA}/runs/`, and exposes one `aux_pane`-bound action tool (`dragon_ride`), headless orchestrator tools (`dragon_wait`, `dragon_list`, `dragon_inspect`), and app-only side-pane tools (`app_get_state`, `app_poll_run`, `app_send_dragon`, `app_stop_run`). A single-file React MCP App (`dist/app.html`) connects via `@modelcontextprotocol/ext-apps` and renders the Unified Turn Timeline with theme-native host CSS variables.

**Tech Stack:** Node.js 24, TypeScript 5.9, `@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`, `zod`, React 19, Vite 8 + `vite-plugin-singlefile`, esbuild, Vitest.

## Global Constraints

- Plugin ID / install directory: `cat-ride-dragon` at `~/.gemini/config/plugins/cat-ride-dragon/`
- Server key in `mcp_config.json`: `rider` (namespaced `cat-ride-dragon_rider`)
- Single `aux_pane` entrypoint on `dragon_ride` with `title: "Cat Ride Dragon"` and `hideFloatingComposer: true`; calling with `{}` defaults to `action: "open"`
- UI resource URI: `ui://cat-ride-dragon/app.html`, MIME type: `text/html;profile=mcp-app`, strict default CSP (no external network scripts/styles)
- Real `codex-cli 0.174.0` behavior: pass `-c approval_policy="never"` for non-interactive runs, auto-add `--skip-git-repo-check` outside git repos, treat pre-turn `item.type === "error"` config warnings as non-fatal trace items unless turn fails or exits non-zero
- Per-event `detail` capped at 64 KB; `dragon_wait` returns compact structured digests (never raw stdout blobs) and surfaces unread `userInterventions` (`sender: "user"`)
- Strict TDD for all server modules: failing test first, verify fail, minimal implementation, verify pass, commit

---

### Task 1: Project Scaffolding & Shared Types

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`, `src/shared/types.ts`

- [ ] **Step 1:** Create `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`, and `src/shared/types.ts` defining `Run`, `Turn`, `TraceEvent`, `FileTouch`, `RunSummary`, `WaitDigest`, `PollResponse`, `ExecutorKind`, `SandboxMode`, `QueueMode`.
- [ ] **Step 2:** Run `npm install` and verify `npx tsc --noEmit` exits 0.
- [ ] **Step 3:** Commit scaffolding (`chore: scaffold cat-ride-dragon project and shared types`).

---

### Task 2: Codex JSONL Event Parser (`CodexEventParser`)

**Files:**
- Create: `src/server/adapters/codex-parser.ts`
- Test: `tests/codex-parser.test.ts`

**Interfaces:**
- Produces: `parseCodexLine(line: string, cwd: string): ParsedCodexSignal` returning `{ sessionId?: string; event?: Omit<TraceEvent, 'seq' | 'turnId' | 'ts'>; finalReply?: string; tokenUsage?: TokenUsage; turnFailedMessage?: string }`.

- [ ] **Step 1:** Write failing unit tests in `tests/codex-parser.test.ts` covering:
  - `thread.started` extracting `thread_id`
  - `item.started` / `item.updated` / `item.completed` for `reasoning`, `command_execution` (with output & exit code), `file_change` (resolving relative/absolute paths into `FileTouch[]`), `agent_message` (setting `finalReply`), and non-fatal config warning `error` items
  - `turn.completed` extracting `usage` tokens
  - `turn.failed` extracting error message
  - Unknown JSON event types and malformed non-JSON lines falling back to `kind: 'raw'`
  - Truncating `detail` strings exceeding 64 KB (keeping tail + truncation notice)
- [ ] **Step 2:** Run `npx vitest run tests/codex-parser.test.ts` and confirm FAIL.
- [ ] **Step 3:** Implement `src/server/adapters/codex-parser.ts`.
- [ ] **Step 4:** Run `npx vitest run tests/codex-parser.test.ts` and confirm PASS.
- [ ] **Step 5:** Commit (`feat: add resilient Codex JSONL event parser`).

---

### Task 3: Persistent Run Store (`RunStore`)

**Files:**
- Create: `src/server/run-store.ts`
- Test: `tests/run-store.test.ts`

**Interfaces:**
- Produces: `class RunStore(dataDir: string)` with `loadAll(): Run[]`, `saveRun(run: Run): void`, `getRun(runId: string): Run | undefined`, `listRuns(conversationId?: string, limit?: number): Run[]`.

- [ ] **Step 1:** Write failing unit tests in `tests/run-store.test.ts` covering:
  - Saving a run atomically to `<dataDir>/runs/<runId>.json` and loading it back in a fresh `RunStore` instance
  - Startup orphan recovery: any persisted `running` or `queued` turn is transitioned to `interrupted` and run status becomes `stopped` with a recovery `status` trace event
  - Filtering `listRuns` by `conversationId` and sorting most-recently-updated first
- [ ] **Step 2:** Run `npx vitest run tests/run-store.test.ts` and confirm FAIL.
- [ ] **Step 3:** Implement `src/server/run-store.ts`.
- [ ] **Step 4:** Run `npx vitest run tests/run-store.test.ts` and confirm PASS.
- [ ] **Step 5:** Commit (`feat: add atomic RunStore with startup orphan recovery`).

---

### Task 4: Executor Adapter Interface & Codex Adapter (`CodexAdapter`)

**Files:**
- Create: `src/server/adapters/types.ts`
- Create: `src/server/adapters/codex-adapter.ts`
- Test: `tests/codex-adapter.test.ts`

**Interfaces:**
- Produces: `ExecutorAdapter` interface (`kind`, `spawnTurn(options): RunningProcessHandle`), `CodexAdapter` (`buildCodexArgs`, `isInsideGitRepo`, `spawnTurn`).

- [ ] **Step 1:** Write failing unit tests in `tests/codex-adapter.test.ts` verifying:
  - Argument construction for initial `codex exec --json` (including `-C`, `-s`, `-c approval_policy="never"`, optional `-m`, optional `--worktree`, auto `--skip-git-repo-check`, and `-` stdin)
  - Argument construction for follow-up `codex exec resume --json` with `<sessionId>` and `-` stdin
  - Spawning a mock binary, streaming stdout JSONL events + stderr, and clean `stop()` via `SIGTERM`
- [ ] **Step 2:** Run `npx vitest run tests/codex-adapter.test.ts` and confirm FAIL.
- [ ] **Step 3:** Implement `src/server/adapters/types.ts` and `src/server/adapters/codex-adapter.ts`.
- [ ] **Step 4:** Run `npx vitest run tests/codex-adapter.test.ts` and confirm PASS.
- [ ] **Step 5:** Commit (`feat: add ExecutorAdapter interface and CodexAdapter`).

---

### Task 5: Orchestration Engine (`RunManager`)

**Files:**
- Create: `src/server/run-manager.ts`
- Create: `tests/fixtures/mock-codex.mjs`
- Test: `tests/run-manager.test.ts`

**Interfaces:**
- Produces: `class RunManager(store: RunStore, adapter: ExecutorAdapter)` with:
  - `dispatch(params): Run`
  - `reply(params): { run: Run; turn: Turn }`
  - `stop(runId: string, clearQueue?: boolean): Run`
  - `wait(runId: string, timeoutSeconds?: number): Promise<WaitDigest>`
  - `getState(conversationId?: string, activeRunId?: string): AppStateSnapshot`
  - `pollRun(runId: string, afterSeq: number): PollResponse`
  - `listRuns(conversationId?: string, limit?: number): RunSummary[]`
  - `inspectTurn(runId: string, turnId?: string, includeCommandOutput?: boolean): TurnInspectResult`

- [ ] **Step 1:** Create `tests/fixtures/mock-codex.mjs` (simulates initial run, resume, multi-step streaming events, slow turns for timeout/interrupt testing, and error exit) and failing unit tests in `tests/run-manager.test.ts` covering:
  - `dispatch` returns immediately with `running` status and streams events incrementally into `pollRun(runId, afterSeq)`
  - `wait` returns early checkpoint on timeout while running, then returns complete digest with `filesTouched` and `finalReply` on completion
  - `reply` with `sender: 'user'` (`Tell Dragon`) while running in `queue` mode waits for active turn then resumes with captured `sessionId`
  - `reply` with `mode: 'interrupt'` stops active turn, marks it `interrupted`, and immediately resumes with the new turn
  - `userInterventions` appear once in `wait()` digest and mark `seenByCat = true`
  - `stop()` terminates process and clears queued turns
- [ ] **Step 2:** Run `npx vitest run tests/run-manager.test.ts` and confirm FAIL.
- [ ] **Step 3:** Implement `src/server/run-manager.ts`.
- [ ] **Step 4:** Run `npx vitest run tests/run-manager.test.ts` and confirm PASS.
- [ ] **Step 5:** Commit (`feat: add RunManager with serialized turn queue, interrupt, and wait checkpoints`).

---

### Task 6: MCP Server & Tool Registration

**Files:**
- Create: `src/server/tools.ts`
- Create: `src/server/index.ts`
- Test: `tests/mcp-server.test.ts`

**Interfaces:**
- Produces: `createRiderServer({ runManager, loadAppHtml })` registering UI resource `ui://cat-ride-dragon/app.html` (`text/html;profile=mcp-app`), model tools (`dragon_ride`, `dragon_wait`, `dragon_list`, `dragon_inspect`), and app-only tools (`app_get_state`, `app_poll_run`, `app_send_dragon`, `app_stop_run`).

- [ ] **Step 1:** Write failing test in `tests/mcp-server.test.ts` using MCP `InMemoryTransport` verifying:
  - `resources/read` returns `ui://cat-ride-dragon/app.html` with MIME `text/html;profile=mcp-app`
  - `tools/list` exposes `dragon_ride` with `aux_pane` entrypoint (`hideFloatingComposer: true`), `dragon_wait`, `dragon_list`, `dragon_inspect`, plus app-only tools with `visibility: ["app"]`
  - Calling `dragon_ride({})` succeeds and returns initial state
  - Calling `dragon_ride({ action: "dispatch", ... })` → `dragon_wait` → `app_send_dragon` works end-to-end via MCP protocol
- [ ] **Step 2:** Run `npx vitest run tests/mcp-server.test.ts` and confirm FAIL.
- [ ] **Step 3:** Implement `src/server/tools.ts` and `src/server/index.ts`.
- [ ] **Step 4:** Run `npx vitest run tests/mcp-server.test.ts` and confirm PASS.
- [ ] **Step 5:** Commit (`feat: implement MCP server with dragon_ride, wait/inspect, and app-only tools`).

---

### Task 7: Side-Pane MCP App UI

**Files:**
- Create: `src/ui/app.html`, `src/ui/main.tsx`, `src/ui/App.tsx`, `src/ui/components/TurnCard.tsx`, `src/ui/components/Composer.tsx`, `src/ui/styles.css`

- [ ] **Step 1:** Implement the React MCP App using `@modelcontextprotocol/ext-apps` (`App`, `applyDocumentTheme`, `applyHostStyleVariables`):
  - Register `ontoolinput`, `ontoolresult`, `onhostcontextchanged` before `app.connect()`
  - Top bar with Cat Ride Dragon mark, Run Picker dropdown, live status badge + ticking timer, sandbox/cwd/tokens meta line, `All | Comms | Files (N)` filter strip, and `Stop` button
  - Unified Turn Timeline (`TurnCard.tsx`): `CAT → DRAGON` / `YOU → DRAGON` prompt bubbles, live-expanded active trace & auto-collapsed completed trace with manual toggle, collapsible command stdout/stderr, Dragon final reply card, clickable file pills calling `com.google.antigravity/toggle-aux-pane` (`fileView`) with toast fallback
  - Sticky bottom composer (`Composer.tsx`): `[Tell Cat | Tell Dragon]` toggle, `Queue | Interrupt` selector when Dragon is running, capability-gated `Tell Cat` via `app.sendMessage()`, direct `Tell Dragon` via `app_send_dragon`
  - Incremental polling via `app_poll_run` (400ms while running, 2500ms while idle)
- [ ] **Step 2:** Run `npm run typecheck` and `npm run build:ui` to confirm single-file `dist/app.html` compiles cleanly.
- [ ] **Step 3:** Commit (`feat: build Cat Ride Dragon unified timeline side-pane MCP App UI`).

---

### Task 8: Plugin Bundle, Build Scripts, Install & End-to-End Verification

**Files:**
- Create: `plugin/plugin.json`, `plugin/mcp_config.json`, `plugin/rules/AGENTS.md`, `plugin/assets/logo.svg`
- Create: `scripts/build-server.mjs`, `scripts/install-plugin.mjs`

- [ ] **Step 1:** Author `plugin/plugin.json`, `plugin/mcp_config.json`, `plugin/rules/AGENTS.md`, crisp high-contrast `plugin/assets/logo.svg`, and build/install scripts.
- [ ] **Step 2:** Run `npm run typecheck && npm test && npm run install:plugin` and verify zero errors.
- [ ] **Step 3:** Run a real end-to-end smoke test spawning the built `dist/server.mjs` over stdio MCP and executing a tiny read-only `codex exec --json` task + `dragon_wait`, confirming real Codex events parse cleanly.
- [ ] **Step 4:** Verify plugin inventory via Antigravity `GetAllPlugins` (or disk fallback) and confirm `cat-ride-dragon` is cleanly registered.
- [ ] **Step 5:** Commit final bundle & build scripts (`feat: package and install cat-ride-dragon Antigravity plugin`).
