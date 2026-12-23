# Cat Ride Dragon — Plugin Design Specification

**Date:** 2026-12-23  
**Plugin ID / Directory:** `cat-ride-dragon` (`~/.gemini/config/plugins/cat-ride-dragon/`)  
**Display Name:** Cat Ride Dragon  
**Repository / Workspace:** `/home/ken/.gemini/antigravity/scratch/cat-ride-dragon`

---

## 1. Problem & Goal

When Gemini (Antigravity) delegates tasks to an external coding agent such as Codex CLI through a raw shell command, Antigravity collapses the background process into a single status line (`background running`). The user cannot observe what Codex is currently doing, cannot inspect how Gemini and Codex are communicating across turns, and cannot easily intervene.

**Cat Ride Dragon** solves this with a dedicated Antigravity plugin modeled around an explicit **Orchestrator ↔ Executor** relationship:

- **Cat (Gemini / Antigravity):** The orchestrator. Breaks down work, writes scoped task briefs, monitors progress at clean checkpoints, reviews changed files, and decides next steps.
- **Dragon (Codex CLI in v1):** The executor. Performs code edits, runs commands/tests, and reports structured outcomes back to Cat.
- **Side Pane (MCP App):** Live window into the Cat ↔ Dragon conversation and the Dragon's real-time execution trace, plus light user controls (`Stop`, clickable files, `Tell Cat`, and direct `Tell Dragon`).

---

## 2. Scope & Non-Goals (v1)

### In Scope (v1)
- **Executor:** Codex CLI (`codex exec --json` and `codex exec resume <session_id> --json`).
- **Clean adapter boundary:** `ExecutorAdapter` interface so Claude Code (`claude -p --output-format stream-json --verbose` + `--resume`) can be added in v2 without touching the MCP tools, store, or UI.
- **Live Side-Pane MCP App:** Unified Turn Timeline showing Cat ↔ Dragon messages, live streaming Dragon activity, auto-folding completed traces, filter bar (`All`, `Comms`, `Files`), clickable file pills, and run switcher.
- **User Controls:** `Stop/Kill`, `Tell Cat` (messages the Gemini conversation), and `Tell Dragon` (sends a direct user instruction to Codex, with `Queue` or `Interrupt & Redirect` when Dragon is busy, logged so Gemini sees it).
- **Persistence:** Run history, turns, and events stored under `${PLUGIN_DATA}/runs/`.
- **Orchestrator Rules:** Bundled `rules/AGENTS.md` instructing Gemini to delegate Codex tasks through `cat-ride-dragon` instead of bare `run_command`.

### Out of Scope (v1)
- Claude Code execution adapter (deferred to v2).
- `codex app-server --stdio` experimental JSON-RPC bridge or interactive mid-turn command approval modals.
- Remote Codex servers (`--remote`) or Codex Cloud runs.

---

## 3. Plugin Architecture & Package Layout

### Installed Plugin Layout (`~/.gemini/config/plugins/cat-ride-dragon/`)

```text
~/.gemini/config/plugins/cat-ride-dragon/
├── plugin.json           # Plugin metadata, logo path, 3 suggested prompts
├── mcp_config.json       # Launches Node MCP server with ${PLUGIN_ROOT} and ${PLUGIN_DATA}
├── rules/
│   └── AGENTS.md         # Orchestrator protocol for Gemini (Cat)
├── assets/
│   └── logo.svg          # Square high-contrast SVG logo (light & dark compatible)
└── dist/
    ├── server.mjs        # Bundled Node.js MCP server
    └── app.html          # Single-file bundled MCP App UI
```

### Source Project Layout (`/home/ken/.gemini/antigravity/scratch/cat-ride-dragon/`)

```text
cat-ride-dragon/
├── package.json
├── tsconfig.json
├── docs/
│   └── superpowers/
│       └── specs/
│           └── 2026-12-23-cat-ride-dragon-design.md
├── plugin/
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── rules/AGENTS.md
│   └── assets/logo.svg
├── src/
│   ├── shared/
│   │   └── types.ts              # Run, Turn, TraceEvent, Digest, QueueMode types
│   ├── server/
│   │   ├── index.ts              # CLI entry (--data-dir, --app-html), stdio MCP server
│   │   ├── tools.ts              # Model & App-only MCP tool registrations + UI resource
│   │   ├── run-store.ts          # Atomic JSON persistence & orphan recovery under PLUGIN_DATA
│   │   ├── run-manager.ts        # Turn lifecycle, queue/interrupt serialization, wait checkpoints
│   │   └── adapters/
│   │       ├── types.ts          # ExecutorAdapter interface
│   │       ├── codex-parser.ts   # Resilient JSONL parser for `codex exec --json`
│   │       └── codex-adapter.ts  # Spawns `codex exec --json` & `codex exec resume`
│   └── ui/
│       ├── index.html            # Entry HTML bundled into single-file dist/app.html
│       ├── main.ts               # App bootstrap, @modelcontextprotocol/ext-apps lifecycle & polling
│       ├── state.ts              # Client view state (active run, filters, fold states, composer)
│       ├── render.ts             # Unified Turn Timeline & component rendering
│       └── styles.css            # Host CSS variable theming (light/dark)
├── scripts/
│   └── build.mjs                 # Bundles server.mjs, single-file app.html, syncs plugin dir
└── tests/
    ├── codex-parser.test.ts
    ├── run-manager.test.ts
    ├── run-store.test.ts
    └── fixtures/
        └── mock-codex.mjs        # Fake codex CLI emitting realistic JSONL streams
```

### Server Naming & `mcp_config.json`
- Server key: `rider` → Antigravity namespaces it as `cat-ride-dragon_rider`.
- Command:
  ```json
  {
    "mcpServers": {
      "rider": {
        "command": "node",
        "args": ["${PLUGIN_ROOT}/dist/server.mjs", "--data-dir=${PLUGIN_DATA}"]
      }
    }
  }
  ```
- Supports optional `CAT_RIDE_DRAGON_APP_HTML` env var override for instant UI hot-iteration without restarting the server.

---

## 4. Data Model

```ts
export type ExecutorKind = 'codex'; // extensible: | 'claude-code'
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type RunStatus = 'running' | 'idle' | 'error' | 'stopped';
export type TurnSender = 'cat' | 'user';
export type TurnStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
export type QueueMode = 'queue' | 'interrupt';

export interface FileTouch {
  path: string;            // Absolute path resolved against run.cwd
  displayPath: string;     // Relative path for compact display
  action: 'created' | 'modified' | 'deleted' | 'unknown';
  additions?: number;
  deletions?: number;
}

export interface TraceEvent {
  seq: number;             // Monotonic per-run sequence number for cursor polling
  turnId: string;
  ts: string;              // ISO-8601 timestamp
  kind:
    | 'status'             // Phase changes (starting, resuming, interrupted, exited)
    | 'reasoning'          // Codex reasoning/thought item
    | 'command'            // Shell command start/update/completion + output
    | 'file_change'        // File edit/create/delete event
    | 'agent_message'      // Codex textual message / final reply
    | 'usage'              // Token usage snapshot
    | 'error'              // Stderr or runtime/protocol error
    | 'raw';               // Fallback for unrecognized JSONL events
  itemId?: string;         // Correlates started -> updated -> completed for an item
  status?: 'in_progress' | 'completed' | 'failed';
  summary: string;
  detail?: string;         // Full command output, reasoning body, diff, or raw JSON
  command?: string;
  exitCode?: number;
  files?: FileTouch[];
}

export interface Turn {
  id: string;              // e.g. "turn-1"
  index: number;           // 1-based display index
  sender: TurnSender;      // 'cat' (Gemini) or 'user' (direct Tell Dragon)
  prompt: string;
  status: TurnStatus;
  startedAt?: string;
  endedAt?: string;
  finalReply?: string;     // Extracted final agent_message for this turn
  errorMessage?: string;
  filesTouched: FileTouch[];
  tokenUsage?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number };
  events: TraceEvent[];
  seenByCat: boolean;      // False for 'user' turns until returned to Gemini in wait/inspect
}

export interface Run {
  id: string;              // e.g. "run-20261223-a1b2"
  conversationId?: string;
  executor: ExecutorKind;
  title: string;
  cwd: string;
  sandbox: SandboxMode;
  model?: string;
  worktree?: boolean;
  sessionId?: string;      // Native Codex thread/session UUID once emitted
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  turns: Turn[];
}
```

---

## 5. MCP Tool Surface & Orchestrator Protocol

### UI Resource
- URI: `ui://cat-ride-dragon/app.html`
- MIME type: `text/html;profile=mcp-app`
- Meta: `{"ui": {"prefersBorder": false}}`
- Strict default CSP (all JS/CSS inlined into the single HTML file; zero external network requests).

### Model Tools (Visible to Gemini / Cat)

To avoid duplicate `+` menu items or multiple side-pane tabs in Antigravity, **one** tool (`dragon_ride`) owns the `aux_pane` entrypoint (`{"type": "aux_pane", "title": "Cat Ride Dragon", "hideFloatingComposer": true}`), while read/wait helpers remain headless model tools:

1. **`dragon_ride`** *(UI bound to `ui://cat-ride-dragon/app.html` + single `aux_pane` entrypoint; all fields optional so `{}` from the `+` menu defaults to `action: "open"`)*
   - Args:
     - `action?: "open" | "dispatch" | "reply" | "stop"` — defaults to `"open"`.
     - `conversationId?: string` — current Antigravity conversation ID for grouping runs.
     - `runId?: string` — target run (optional for `"open"`, required for `"reply"` / `"stop"`).
     - `title?: string` — short human label for the run (3–8 words; used with `"dispatch"`).
     - `prompt?: string` — scoped task brief or follow-up from Cat to Dragon (required for `"dispatch"` and `"reply"`).
     - `cwd?: string` — absolute working directory (required for `"dispatch"`).
     - `sandbox?: SandboxMode` — defaults to `"workspace-write"` (used with `"dispatch"`).
     - `model?: string` — optional Codex model override.
     - `worktree?: boolean` — optional `--worktree` flag (used with `"dispatch"`).
     - `mode?: "queue" | "interrupt"` — defaults to `"queue"` (used with `"reply"` when Dragon is busy).
     - `clearQueue?: boolean` — defaults to `true` (used with `"stop"`).
   - Behavior:
     - **`open`:** Opens/focuses the side pane and returns the latest run snapshot.
     - **`dispatch`:** Creates `Run` + Turn 1 (`sender: "cat"`), spawns `codex exec --json`, and **returns immediately** (`< 100 ms`) with `{ runId, turnId, status: "running" }`. Returning immediately causes Antigravity to auto-open/focus the side pane at `t = 0` while Codex streams live.
     - **`reply`:** Adds a new Turn (`sender: "cat"`) to `runId`. Runs `codex exec resume <sessionId> --json` immediately if idle, or queues/interrupts if running. Returns immediately and refreshes the open side pane.
     - **`stop`:** Sends `SIGTERM` (5 s `SIGKILL` grace) to the active Codex process, marks the active turn `interrupted`, optionally clears queued turns, and updates the side pane.

2. **`dragon_wait`** *(headless model tool — no UI resource)*
   - Args: `{ runId: string; timeoutSeconds?: number }` (default `60`, clamped to `5..120`).
   - Behavior: Resolves as soon as the active turn reaches a terminal state (`completed` / `failed` / `interrupted`) **and** no queued turns remain, OR when `timeoutSeconds` elapses.
   - Returns a compact structured **Digest** (never raw megabytes of stdout):
     - `runId`, `runStatus`, `sessionId`
     - `activeTurn`: `{ id, index, sender, status, elapsedMs, currentPhase, recentCommands, filesTouched, finalReply, errorMessage }`
     - `queuedCount`: number of pending queued turns
     - `userInterventions`: array of any `sender: "user"` turns with `seenByCat === false` (prompt, status, finalReply, filesTouched), marking them `seenByCat = true` once delivered to Cat.
     - `guidanceHint`: concise status note (e.g. `"Still running (command: npm test). Call dragon_wait again to continue monitoring."`).

3. **`dragon_list`** *(headless model tool)*
   - Args: `{ conversationId?: string; limit?: number }`.
   - Behavior: Lists runs with id, title, status, turn count, elapsed time, and touched file count.

4. **`dragon_inspect`** *(headless model tool)*
   - Args: `{ runId: string; turnId?: string; includeCommandOutput?: boolean }`.
   - Behavior: Fetches detailed trace items (including truncated command stdout/stderr up to 32 KB) when Gemini wants to investigate a failing test or error without dumping everything into `dragon_wait`.

### App-Only Tools (`visibility: ["app"]`, Hidden from Gemini)

1. **`app_get_state`** — `{ conversationId?: string; activeRunId?: string }` → returns run list summaries + full snapshot of the active run.
2. **`app_poll_run`** — `{ runId: string; afterSeq: number }` → returns run metadata, updated turn headers, and only `TraceEvent`s with `seq > afterSeq` (keeps polling tiny and smooth).
3. **`app_send_dragon`** — `{ runId: string; prompt: string; mode: "queue" | "interrupt" }` → creates a `sender: "user"` turn (`seenByCat: false`), executes/queues/interrupts via `RunManager`, and returns the updated turn snapshot.
4. **`app_stop_run`** — `{ runId: string }` → stops the active turn and clears queued turns.

### Orchestrator Rules (`rules/AGENTS.md`)
- Always use `cat-ride-dragon` (`dragon_ride(action="dispatch")` → `dragon_wait` → `dragon_ride(action="reply")`) instead of running `codex` through `run_command`.
- Always pass `conversationId` from `<user_information>` and an explicit `cwd`.
- Keep `dispatch` prompts self-contained with clear goals, constraints, and verification commands.
- Loop `dragon_wait` while `runStatus === "running"` (giving the user brief updates only if something notable happens or intervention is needed).
- When `userInterventions` is non-empty, explicitly acknowledge and respect the user's direct instructions to Dragon rather than overriding them.
- After Dragon finishes, verify key outcomes before reporting completion to the user.

---

## 6. Codex CLI Adapter & Event Parsing

### Invocation Details (`CodexAdapter`)
- **Initial turn (`start`):**
  ```text
  codex exec --json -C <cwd> -s <sandbox> [--skip-git-repo-check] [-m <model>] [--worktree] -
  ```
  Prompt is passed via `stdin` (with `-`) to avoid shell quoting/length limits.
- **Follow-up turn (`resume`):**
  ```text
  codex exec resume --json [-m <model>] [--skip-git-repo-check] <sessionId> -
  ```
  Spawned with `cwd: run.cwd`, prompt passed via `stdin`.
  *(If a first turn was interrupted before `sessionId` was emitted, `RunManager` cleanly falls back to starting a fresh `codex exec --json` session for the next turn and notes the new session ID.)*
- **Git repo check:** Before spawning, `CodexAdapter` checks whether `cwd` (or any parent directory) contains `.git`. If not, it automatically adds `--skip-git-repo-check`.

### JSONL Stream Normalization (`CodexEventParser`)
Line-buffered parser over `stdout` (plus captured `stderr` chunks):
- Captures `thread_id` / `session_id` from `thread.started` (or any top-level session event).
- Maps known Codex event shapes to normalized `TraceEvent`s:
  - `item.started` / `item.updated` / `item.completed`:
    - `reasoning` → `kind: 'reasoning'`
    - `command_execution` → `kind: 'command'` (command text, aggregated output, exit code, status)
    - `file_change` → `kind: 'file_change'` (extracted `FileTouch[]` resolved to absolute `file://` paths)
    - `agent_message` → `kind: 'agent_message'` (latest completed message sets `turn.finalReply`)
  - `turn.completed` → extracts `usage` (`input_tokens`, `output_tokens`, `cached_input_tokens`) into `kind: 'usage'` and updates `turn.tokenUsage`.
  - `turn.failed` / `error` → `kind: 'error'` and sets `turn.errorMessage`.
- **Resilience:** Any unrecognized JSON object emits `kind: 'raw'` with a readable summary; non-JSON stdout lines are emitted as `kind: 'raw'` rather than crashing the stream.

### Turn Queue & Interrupt Semantics (`RunManager`)
- Each `runId` owns a single serialized runner slot: at most **one** `codex` child process runs per `runId` at any time.
- **`mode: "queue"`:** Appends a `queued` turn to `run.turns`. As soon as the active process exits, `RunManager` automatically dequeues and starts the next queued turn.
- **`mode: "interrupt"`:** Marks the active turn `interrupted`, sends `SIGTERM` (5 s `SIGKILL` fallback), waits for process exit, places the new turn at the head of the queue, and launches it via `codex exec resume`.

---

## 7. Side-Pane UI Design

### Visual Structure (Unified Turn Timeline)
1. **Top Bar:**
   - Brand mark (`Cat Ride Dragon`), **Run Picker** dropdown (runs in current conversation first, with live green pulsing dot for running runs), live status badge (`Running` + ticking `mm:ss` timer | `Idle` | `Error` | `Stopped`).
   - Sub-header: `codex · <sandbox> · <short cwd>` on left, cumulative token count on right.
   - Control strip: Filter pills (`All` | `Comms` | `Files (N)`) on left; **`Stop`** button on right (enabled while running).
2. **Main Scroll Area:**
   - **`All` mode (default):** Vertical list of **Turn Cards** (`Turn 1 · CAT → DRAGON`, `Turn 2 · YOU → DRAGON`).
     - Prompt bubble with distinct accent for **Cat** vs **You**.
     - **Trace block:** Expanded live for the currently running turn (showing streaming reasoning, running/completed shell commands with collapsible output, file changes, and errors). Automatically collapses to a one-line summary (`▸ Trace: 2 thoughts · 4 commands · 3 files`) once the turn finishes; user can expand/collapse any turn manually (user toggle overrides auto-fold).
     - **Dragon reply block:** Rendered cleanly at the bottom of the turn once available.
     - **Files touched strip:** Compact clickable pills (`src/auth.ts +24 -6`). Clicking calls `com.google.antigravity/toggle-aux-pane` with `{ tabType: "fileView", uri: "file://<absPath>" }`.
     - Queued turns show a subtle `Queued — waiting for current turn` card.
   - **`Comms` mode:** Shows only Cat/You prompts and Dragon final replies (hides low-level trace blocks for fast reading).
   - **`Files` mode:** Aggregated list of all files touched across the run with action badge (`created` / `modified` / `deleted`), turn number, and click-to-open.
3. **Sticky Bottom Composer (`hideFloatingComposer: true`):**
   - Target toggle: **`Tell Cat`** vs **`Tell Dragon`**.
   - When `Tell Dragon` is selected **and** Dragon is running, displays a compact mode selector: `Queue` (default) | `Interrupt`.
   - Textarea (`Enter` to send, `Shift+Enter` for newline) + Send button.
   - `Tell Cat` calls `app.sendMessage()` with `[Cat Ride Dragon · <runTitle> (<runId>)] <message>`. Automatically disabled/hidden if `app.getHostCapabilities()?.message` is unavailable (e.g. global view).
   - `Tell Dragon` calls `app.callServerTool({ name: "app_send_dragon", ... })`.

### Polling & Theme Integration
- Uses `@modelcontextprotocol/ext-apps` (`App`, `applyDocumentTheme`, `applyHostStyleVariables`).
- Registers `ontoolinput`, `ontoolresult`, and `onhostcontextchanged` **before** `app.connect()`.
- Polls `app_poll_run` every `400 ms` while active run status is `running`, slowing to `2500 ms` while idle (to pick up new turns initiated by Gemini even before `dragon_ride` updates the view).
- Styling uses Antigravity host CSS variables with sensible fallbacks for both dark and light themes; zero external fonts/CDNs.

---

## 8. Error Handling & Edge Cases

| Scenario | Handling |
| --- | --- |
| `codex` binary missing or not authenticated | Process spawn error or non-zero exit + stderr captured into `error` event and `turn.errorMessage`; surfaced in side pane and `dragon_wait`. |
| Non-git working directory | `CodexAdapter` checks for `.git` up the directory tree and passes `--skip-git-repo-check` automatically. |
| Codex CLI emits new/unknown JSONL fields | Parser preserves raw payload in `kind: "raw"` trace event without throwing. |
| MCP server restarts while a run was active | `RunStore` scans persisted runs on startup and transitions any `running` / `queued` turns to `interrupted` with a status note. |
| Side pane closes or reloads mid-run | No client-only state is relied upon; `app_get_state` reloads complete run history and resumes live polling immediately. |
| Interrupt called before `sessionId` exists | Stops process cleanly; next turn starts a new Codex session and records an informational `status` trace event. |
| Huge command output (> 100 KB) | Per-event `detail` capped at 64 KB in memory/disk (keeping tail + truncation notice) so polling and persistence stay fast. |
| `toggle-aux-pane` unsupported or returns `isError` | Shows subtle inline toast with the file path copied/selectable instead of failing silently. |

---

## 9. Testing & Verification Strategy

1. **Unit Tests (`node --test` / Vitest):**
   - `codex-parser.test.ts`: Validates parsing of `thread.started`, `reasoning`, `command_execution`, `file_change`, `agent_message`, `turn.completed` usage, unknown JSONL events, and malformed lines.
   - `run-manager.test.ts`: Uses `tests/fixtures/mock-codex.mjs` to test dispatch → streaming events → `dragon_wait` timeout checkpoint → completion → `Tell Dragon` queue → `Tell Dragon` interrupt & redirect → `userInterventions` flag clearing when Cat calls `dragon_wait`.
   - `run-store.test.ts`: Atomic save/load and startup recovery of stale `running` turns.
2. **Real Codex CLI Integration Smoke Test:**
   - Executes a small read-only `codex exec --json` prompt against a temp directory through `CodexAdapter` to confirm exact compatibility with locally installed `codex-cli 0.174.0` JSONL event schema, updating `CodexEventParser` if any field names differ.
3. **Plugin & MCP App Verification:**
   - Build and deploy into `~/.gemini/config/plugins/cat-ride-dragon/`.
   - Verify MCP stdio handshake (`initialize`, `tools/list`, `resources/read` for `ui://cat-ride-dragon/app.html` with MIME `text/html;profile=mcp-app`).
   - Verify Antigravity plugin discovery (`GetAllPlugins` inventory) and inspect rendered UI in both light and dark themes.
