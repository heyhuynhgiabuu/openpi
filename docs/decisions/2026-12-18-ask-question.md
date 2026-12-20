# Decision: First-Party `openpi.ask` Durable Extension & Docked Question Card UI

- **Date:** 2026-12-18
- **Status:** Accepted
- **Issue:** `#411`

## Context

When a user delegates ambiguous multi-step work (especially during Orchestrator read-only Plan mode or architecture design), plain-text questions force the agent to end its turn and rely on free-form prose replies. OpenPi already owns a durable, crash/restart-safe UI gate transport (`PendingUiGatesDoc` + `UiGateResponseSignal` + `ExtensionUiRequest` / `ExtensionUiResponse`), while desktop policy and review gates render via global modals (`ExtensionUiOverlay`).

To reach parity with Antigravity's structured `ask_question` flow while respecting OpenPi's authority boundaries (renderer is render-only; Electron main + `pi-durable` own tool execution, persistence, and restart recovery), we introduce a first-party `openpi.ask` durable extension surfacing a single read-only desktop tool (`ask_question`) paired with a non-blocking Question Card docked directly above `<Composer>`.

## Decisions

1. **Approved first-party `openpi.*` durable extension (explicit non-`deferred` exception):**
   - `openpi.ask` registers one model-callable tool: `ask_question` (`callers: ['model']`, `executionMode: 'sequential'`, `replay: 'safe'`).
   - Like `openpi.subagents`, `ask_question` is **not** marked `deferred: true`: in OpenPi, `createToolSearchExtension()` is only installed when at least one enabled MCP server exists (`electron/pi/durable/mcpWiring.ts`), and `callers: ['model']` excludes the tool from QuickJS `codemode`. Marking `ask_question` deferred would make it unreachable in vanilla sessions without MCP servers and during Orchestrator planning. Its schema and description are kept intentionally terse, and registration is gated on `options.tools !== false`.
2. **Durable parking via `ToolPark` + `PendingUiGatesDoc`:**
   - `ask_question.execute()` parks natively via `@earendil-works/pi-durable` `ToolPark` (`{ kind: 'sleep', signals: [UiGateResponseSignal.key('ask:' + api.callId)] }`) using `uiGate.hookBridge.park()` and `readDecision()`.
   - Structured answers are encoded as Zod-validated JSON inside the existing `ExtensionUiResponse.value` string (`askQuestionResponsePayloadSchema`), keeping `UiGateResponseSignal` v1 100% compatible with existing SQLite databases.
   - `isGateTaskStale(task, signalKey)` preserves existing `beforeTool` semantics (`phase !== 'call'`) for non-`ask:` gates while keeping `ask:` tool-body gates non-stale across `sleeping`, `(running|pending, phase === 'parked')`, and pre-wake `(running|pending, phase === 'execute')` crash windows.
   - `harness.abort()` cancels parked `ask_question` tasks and `prunePendingGates` emits `ui_prompt_end` to dismiss the card cleanly.
3. **Three-layer child subagent exclusion:**
   - Child subagents must never pop interactive user questions directly. `openpi.ask` is removed in `buildChildAgentChange` (`subagentAgents.ts`), preserved in `createMcpIsolationReconciler` (`multiHarnessMcp.ts`) across MCP/trust reconciliations, and guarded at runtime inside `ask_question.execute()` via `ConversationPolicyDoc.rootConversationId !== undefined` before parking.
4. **Read-only & Orchestrator Plan compatible:**
   - `ask_question` performs zero filesystem, shell, network, or Git mutations; it passes straight through `Strict`, `Scoped`, `YOLO`, and Orchestrator read-only Plan mode without triggering a permission confirmation.
5. **Disjoint desktop UI routing & cross-session isolation:**
   - `durableMainUiGate` guarantees every durable gate carries `context.conversationId` (falling back to `{ conversationId: gate.conversationId }` if attribution enrichment is unavailable).
   - `ExtensionUiOverlay` suppresses all `method: 'ask_question'` requests so they never cause head-of-line blocking ahead of `confirm`/`preapply_review` modals or hide the Browser `WebContentsView`.
   - `<AskQuestionDock>` mounts directly above `<Composer>` in `ConversationWorkspace` and matches only `req.context?.conversationId === activeConversationId`. Background sessions awaiting an answer surface via `sessionActivity` (`needs_input` in the sidebar and `NotificationInbox`), and `sessionEventPipe` scopes `awaitingPrompt` to the active conversation ID.
   - Pressing `Escape` inside `<AskQuestionDock>` stops event propagation (blurring the `Other` input or collapsing the card) so it does not trigger global `interruptAgent`.
   - Mobile Remote (`extensionUiBridge.ts`) continues to bridge only `confirm` and `preapply_review`; `ask_question` stays desktop-only while remote devices still observe `needs_input` status.

## Consequences

- Agents in root conversations (normal mode and Orchestrator Plan mode) can clarify multi-choice decisions without ending their turn, and pending questions survive renderer reload and full Electron app restarts.
- Users can keep scrolling and reading the conversation while answering, or collapse/skip/dismiss the card cleanly.

## Amendment (2026-12-20) — Mobile PWA Remote Bridge

Bullet 5 above originally kept `ask_question` desktop-only. Remote monitoring users could therefore see `needs_input` while unable to unblock a parked question from their phone.

- `openpi.ask` (`method: 'ask_question'`) now bridges through `electron/remote/extensionUiBridge.ts` over the **existing** bearer-gated `POST /api/gates/:id/approve` and `POST /api/gates/:id/deny` endpoints (zero allowlist expansion), carrying `remoteAskQuestionPayloadSchema` (`{ kind: 'ask_question', questions }`) with `kind: 'input'`.
- Structured option selections (exact raw option strings matching `AskQuestionDock.tsx`, including `(Recommended) ` prefixes), explicit per-question skips, and `/deny` dismissals are available whenever Remote monitoring is enabled.
- Any non-empty trimmed free-text `other` answer is gated behind the Phase 9.4 `controlEnabled` toggle (`403 remote_control_disabled`) so monitoring-only sessions cannot inject arbitrary text into tool output; the PWA disables the `Other` input with an explanation when `controlEnabled` is false.
- `GateRegistry.resolveRemotely` verifies gate existence, constant-time `gateToken`, and expiry **before** running `electron/remote/askQuestionGate.ts` validation, preserving `409`/`410` race semantics and leaving the gate pending on `400`/`403`. `askQuestionAnswerItemSchema.strict()` is enforced at the HTTP boundary (`electron/remote/protocol.ts`), mismatched fields (`approvedIndexes` on `ask_question`, `answers` on `/deny` or non-`ask_question` gates) return `400`, and `onAudit` emits only action/count/boolean metadata (never answer or `other` text).
- `serverHttp.ts` keeps the 64 KB `MAX_BODY_BYTES` cap unchanged; the PWA surfaces `403` and `413` errors without dropping the card.
