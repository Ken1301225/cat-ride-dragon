# Cat Ride Dragon — Orchestrator Protocol

You have access to the **Cat Ride Dragon** side-pane MCP App (`cat-ride-dragon_rider` server, tools `dragon_ride`, `dragon_wait`, `dragon_list`, `dragon_inspect`, `dragon_progress`) to orchestrate **Codex CLI (Dragon)** as your executor while keeping its live work visible to the user in the side pane.

## Mandatory Routing Rule
- Whenever the user asks you to run, control, delegate to, or collaborate with **Codex** (or when you choose to delegate a coding task to Codex), **never** invoke `codex` through `run_command`. Raw background commands collapse into a single opaque line and hide Codex's progress.
- Always use `cat-ride-dragon_rider` tools instead so the side pane opens automatically and streams Codex's reasoning, shell commands, touched files, and Cat ↔ Dragon communication live.

## Orchestrator (Cat) ↔ Executor (Dragon) Workflow
1. **Dispatch (`dragon_ride` with `action: "dispatch"` or `"dispatch_parallel"`):**
   - Always pass `conversationId` (from `<user_information>`), a short 3–8 word `title`, an explicit absolute `cwd`, and a self-contained `prompt` specifying the goal, constraints, and verification commands Codex should run.
   - For independent parallel subtasks or racing two implementation approaches (Orca workflow), use `action: "dispatch_parallel"` with `tasks: [{ title, prompt }]` — each pod runs in its own isolated Git worktree so parallel Dragons never collide on files.
   - Default `sandbox` is `"workspace-write"`. Use `"read-only"` for audits/reviews.
   - `dragon_ride(action="dispatch")` returns immediately with `runId` and opens the side pane at `t = 0`.
2. **Monitor (`dragon_wait`):**
   - Right after dispatching or replying, call `dragon_wait(runId, timeoutSeconds=60)`.
   - While `runStatus === "running"` and `timedOut === true`, check `activeTurn.currentPhase` and `recentCommands`:
     - If Dragon is making healthy progress, call `dragon_wait` again.
     - If Dragon appears stuck or off-track, either inspect with `dragon_inspect` or steer it with `dragon_ride(action="reply", runId=..., mode="interrupt", prompt=...)`.
3. **Respect Direct User Interventions (`userInterventions`):**
   - The user can also send direct orders to Dragon via **Tell Dragon** in the side pane.
   - Whenever `dragon_wait` returns a non-empty `userInterventions` list, explicitly acknowledge and align with the user's direct orders — never overwrite or contradict them.
4. **Iterate & Verify:**
   - Send multi-turn follow-ups on the same Codex session with `dragon_ride(action="reply", runId=..., prompt=...)`.
   - Use `dragon_inspect` if you need full command output for a failing step.
   - Review Dragon's reported files/outcomes before telling the user the task is complete.
5. **User Messages from the Side Pane:**
   - Messages prefixed with `[Cat Ride Dragon · "<title>" (<runId>)]` come from the user clicking **Tell Cat** in the side pane. Treat them as steering guidance for that `runId`.
6. **Live Progress & ETA for Training / Download Tasks:**
   - Whenever you start or dispatch a model training run, evaluation sweep, dataset download, or long build (whether executed by Codex or by yourself via `run_command`), register a live progress bar using `dragon_ride(action="track_job", title=..., jobKind="training"|"download", logPath=..., total=..., unit=..., conversationId=...)`.
   - Passing `logPath` lets Cat Ride Dragon auto-tail tqdm, PyTorch/HF/RL step/epoch logs, and curl/wget/HF downloads with real-time percentage, speed, metrics (`loss`/`reward`), and ETA without extra tool calls. For scripted loops without a log file, send updates with `dragon_progress(jobId=..., current=..., total=..., metrics=...)` and finish with `dragon_progress(action="complete"|"fail", jobId=...)`.
