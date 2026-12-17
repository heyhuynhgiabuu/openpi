# Opt-In `openpi.orchestrator` Planner ↔ Executor Durable Mode

- **Date:** 2026-12-17
- **Status:** Accepted (owner decision)
- **Related:** `AGENTS.md` (built-in tool registration), Issue `#401`

## Context

Running a single flagship reasoning model for every file read, edit, and test loop burns tokens and latency; conversely, running a small fast model for architectural design and review produces brittle plans. OpenPi's subagent routing (PR `#400`) covers delegated child tasks, but single-conversation workflows also benefit from an Antigravity-style **Orchestrator** mode that separates planning (high-capability Planner model, read-only investigation) from execution (faster/cheaper Executor model, full tool access) inside one durable conversation.

Because OpenPi hosts agents on `@earendil-works/pi-durable` and does not load user `.ts` extensions on the durable runtime, an Orchestrator protocol with out-of-band plan-mode enforcement must be an OpenPi-owned first-party `openpi.*` durable extension, strictly **opt-in per conversation** (disabled by default) and approved by this decision doc under `AGENTS.md`.

## Decision

### 1. First-Party Opt-In Durable Extension (`openpi.orchestrator`)

- Registered in `MultiDurableHarness` alongside `openpi.subagents` and `openpi.browser`, but **disabled by default** on every conversation until the user explicitly selects Orchestrator mode in the Composer `ModelPicker`.
- **Per-conversation durable state** lives in `OrchestratorDoc` (`kind: 'openpi.orchestrator.state'`, `history: 'latest'`, `fork: 'current'`). Orchestrator activation is NEVER toggled via `AgentDoc.extensions` because `createMcpIsolationReconciler` owns `AgentDoc.extensions` across trust/MCP reloads.
- **Child conversation isolation:** `openpi.orchestrator` is explicitly excluded from task-owned subagents in both `buildChildAgentChange` (`subagentAgents.ts`) and `foreignExtensions(cwd, isChild)` (`multiHarnessMcp.ts`). All prompt sections, hooks, and tools also guard on `!policyDoc?.rootConversationId && orch.enabled === true`.
- **Plain model selection disables Orchestrator:** selecting any plain model via `set_model` atomically sets `OrchestratorDoc.enabled = false` and restores `AgentDoc.modelTools` before applying the chosen model.

### 2. Deferred Sequential Model-Only Tool Surface

- Exposes two tools, both registered with `deferred: true`, `callers: ['model']`, `executionMode: 'sequential'`, `replay: 'safe'`:
  - `exit_plan_mode({ plan })` — transitions `plan → execute`, switches `AgentDoc.model` / `thinkingLevel` to the configured Executor, records `executeStartedAtTurn` from `LiveDoc.run.turns`, and swaps offered tools.
  - `enter_plan_mode({ summary, reason? })` — transitions `execute → plan`, switches `AgentDoc.model` / `thinkingLevel` back to the Planner, and surfaces the Executor's status report under `[plan review]`.
- **Single-call-per-round invariant:** `ToolTask.beforeTool` rejects `exit_plan_mode` or `enter_plan_mode` whenever `LiveDoc.tools.length > 1`, preventing same-round races such as `[exit_plan_mode, edit]`. It also blocks both tools when Orchestrator is disabled, in the wrong phase, or in a child conversation.
- **Non-destructive `AgentDoc.modelTools` updates:** phase transitions mutate `AgentDoc.modelTools` in-place inside the transaction, preserving any tools previously loaded by `tool_search` (`add`) or explicitly removed (`remove`), and deleting `modelTools` when both lists become empty on disable.

### 3. Lifecycle, Turn Cadence & Failure Safety

- **Cadence review (`GenerationTask.afterTools`):** rather than spawning a task on every round, `afterTools` snapshots `LiveDoc` and compares `(live?.run?.turns ?? 0) - executeStartedAtTurn >= reviewCadence` (default `25`, configurable `1..200`). Only when cadence hits does it spawn `OrchestratorCadenceTask`, which calls `conv.admit(tx, { type: 'input', whenBusy: 'steer', ... })` before any table writes and flips `execute → plan` with the Planner model.
- **Normal completion (`GenerationTask.afterRun`):** spawns `OrchestratorResetTask` to reset `execute → plan` and restore the Planner model for the next user turn.
- **Abort / error safety net:** because `pi-durable` does not fire `afterRun` on abort, `model_error`, `turn_limit`, or `restart_limit`, `MultiDurableHarness.prompt` and `.queue` atomically reset `execute → plan` whenever `LiveDoc.run` is absent before admitting new input.
- **Fork safety:** `conversationCreated` resets `OrchestratorDoc` to `plan` + Planner ONLY when `conversation.parent !== undefined && orch.enabled === true`, never allocating `OrchestratorDoc` rows on normal sessions or subagents.

### 4. Out-of-Band Plan-Mode Read-Only Enforcement & OS Boundary

Enforced in Electron main (`openpi.policy`) **before** YOLO mode:

- **Hard-blocked in `plan` phase:** `write`, `edit`, `subagent_spawn`, `subagent_message`, `browser_click`, `browser_fill`, `browser_press_key`, `mcp__*__evaluate_script`, presetless `subagent`, and non-readonly `subagent` presets. Read-only `subagent` presets (`readonly: true`) and `read` remain allowed.
- **`bash` in `plan` phase:** `orchestratorBashGuard.ts` reuses quote-aware `splitShellSegments` to auto-allow strictly read-only inspection commands (no redirects, no command/process substitution, allowlisted read-only commands and read-only `git` subcommands). Any other `bash` command parks behind `parkAtGate` user confirmation even in YOLO mode.
- **macOS OS boundary:** when local sandbox is active and a non-child conversation is in `plan` phase, `buildMacosSeatbeltProfile({ ..., readOnlyWorkspace: true })` omits the workspace root from both `file-write*` / `file-link file-clone` and `.env.example` write-allow rules while keeping the sandbox temp dir writable. Non-macOS and SSH remote conversations rely on the out-of-band policy gate above (honest boundary; no fake OS claims).

### 5. Cross-Provider Tradeoff & v1 Cuts

- **Cross-provider cache-miss notice:** Settings displays a non-blocking informational notice when Planner and Executor belong to different providers because prompt-cache prefixes cannot be shared across providers. When Planner and Executor are the same model, phase separation (`plan` vs `execute`) is still preserved while skipping redundant model switches and omitting the notice.
- **Deliberate v1 cuts:**
  - No `onYield` hook (Executor answers directly on completion; `afterRun` resets to `plan`).
  - No per-round counter task in `afterTools` (uses `LiveDoc.run.turns - executeStartedAtTurn`).
  - No automatic phase flip on user `steer` in v1.

## Consequences

- `AGENTS.md` built-in tool wording is updated to list `openpi.orchestrator` alongside `openpi.browser` as approved first-party `openpi.*` durable extensions.
- Conversations that never enable Orchestrator incur zero prompt tokens, zero `OrchestratorDoc` writes, and zero extra tasks.
