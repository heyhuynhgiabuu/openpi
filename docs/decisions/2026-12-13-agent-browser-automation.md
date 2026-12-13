# Agent Browser Automation — chrome-devtools-mcp now, `openpi.browser` next

- **Date:** 2026-12-13
- **Status:** Accepted (owner decision)
- **Related:** `AGENTS.md` (tool-registration amendment), `docs/development/browserAutomation.md`

## Context

Two separate surfaces let an agent drive a browser, and both are approved:

1. **External Chrome via `chrome-devtools-mcp`** through OpenPi's existing pi-mcp + codemode wiring (`electron/pi/durable/mcp.ts`, `mcpConfig.ts`): MCP servers are declared in the global `<agentDir>/mcp.json`, or in `<workspace>/.pi/mcp.json` for trusted projects only; tools surface to the model as `mcp__<server>__<tool>` and are registered `deferred` under the default `codemode` exposure, reachable through `tool_search` and codemode scripts (`codemodeWiring.ts` is on by default).
2. **The in-app Browser tab** (later PRs) driven by an OpenPi-owned `openpi.browser` durable extension. User `.ts` extensions are not loaded on the durable runtime (`electron/services/durableInventory.ts:18`), so this surface cannot come from a user extension — it must be OpenPi-owned.

That second point required amending the AGENTS.md tool-registration line, which previously admitted no built-in tools at all. It now reads: *"OpenPi registers no built-in `Agent` customTools, and no built-in tools at all except first-party `openpi.*` durable extensions that surface OpenPi-owned desktop surfaces (currently `openpi.browser`); each needs an approved decision doc, registers its tools `deferred`, and keeps privileged work in Electron main."* This document is that decision doc for `openpi.browser`.

### Why not `--remote-debugging-port`

Launching the OpenPi Electron app with `--remote-debugging-port` exposes **every** `webContents` — including OpenPi's privileged renderer — to any local process that can connect to the port. That defeats the desktop's security boundary; it is rejected.

### Why not point chrome-devtools-mcp at Electron

chrome-devtools-mcp attaches over that same debugging port, so it inherits the rejection above, and driving it inside OpenPi would reimplement/wrap a devtools transport OpenPi already owns ("never wrap" rule). External Chrome stays an external tool; the in-app surface uses OpenPi's own CDP session manager.

## Decision

### Now (this PR)

- Document the chrome-devtools-mcp recipe for users (`docs/development/browserAutomation.md`): pinned `npx` version, `--isolated`, `--headless`, `exposure: "codemode"`.
- Desktop policy gates `mcp__*__evaluate_script` (any MCP server) behind a per-call confirm prompt showing the server name and a truncated script preview; deny/cancel/absent-ask blocks (`electron/pi/durable/policy.ts`).

### `openpi.browser` (approved shape for future PRs)

- **Tool surface** (all registered `deferred: true` so codemode + `tool_search` reach them): `browser_navigate_page`, `browser_take_snapshot` (a11y tree with uids), `browser_click{uid}`, `browser_fill{uid, value}`, `browser_press_key{key}`, `browser_take_screenshot`, `browser_list_console_messages`, `browser_wait_for{text[], timeout}`.
- **No `evaluate_script`, no `Runtime.evaluate`, no `callFunctionOn`** — enforced by a single CDP session manager with a domain/method allowlist, not by per-tool discipline.
- **One debugger owner**, shared with the element picker: mutually exclusive; the picker reports blocked while the agent controls the view.
- **Navigation policy:** loopback is always allowed (deliberate simplification); non-loopback navigation asks the user via the existing `ReviewAsk` gate with a 3-way select (Allow once / Allow for this conversation / Deny) — which already surfaces `needs_input` + inbox rows for background sessions. Redirects are re-checked while the agent holds control.
- **One controlling conversation at a time**, locked by `conversationId`; released at run end or by the user's **Stop** affordance (Stop releases control, it does not abort the run).
- **Renderer surface:** when the agent starts controlling, main emits agent state and the renderer opens/shows the Browser tab with an "Agent is controlling" badge plus the Stop button.
- **Remote/SSH conversations** get a clear error — the in-app browser renders local pages only.
- **Untrusted content:** page content is fenced and capped as untrusted data; screenshots are returned as image content (PNG, viewport).

## Consequences and PR plan

- **PR 1 (this):** this decision doc, the AGENTS.md amendment, the `browserAutomation.md` recipe, the `evaluate_script` policy rule, and a QA spike proving chrome-devtools-mcp works over the existing codemode wiring.
- **PR 2:** CDP session manager (domain allowlist, debugger ownership shared with the element picker), picker migration onto it, agent navigation policy, per-conversation control lock.
- **PR 3:** the `openpi.browser` extension tools, snapshot/uid implementation, IPC + "Agent is controlling" badge/Stop, end-to-end wiring.

- The `evaluate_script` gate only covers MCP servers OpenPi hosts; a user-run MCP server outside OpenPi is outside this policy's reach (unchanged — desktop policy has never covered out-of-process tools).
- Rejected alternative recorded: driving the agent through the DevTools MCP server against the Electron app itself — see above.
