# Permission Modes (`Strict` / `Scoped` / `YOLO`) & Policy Unification

- **Date:** 2026-12-15
- **Status:** Accepted (owner decision — Option A)
- **Related:** `AGENTS.md`, `ROADMAP.md`, `docs/decisions/2026-12-13-agent-browser-automation.md`, `docs/decisions/2026-09-13-remote-access-deferred.md`, `docs/decisions/2026-12-08-remote-prompt-phase-9-4.md`

---

## Context

OpenPi hosts `@earendil-works/pi-durable@1.10.0` in Electron main. Pi's core runtime is intentionally minimal and YOLO by default, while OpenPi provides optional desktop guardrails in Electron main (`openpi.policy`, `openpi.review`, `openpi.browser`, `protectedPaths.ts`, `highRisk.ts`).

Prior to this decision:
1. Policy controls were fragmented across `openpi.policy`, `openpi.review`, and `openpi.browser` (causing double prompts on `soft`/`scope` edits with pre-apply review, and leaving `openpi.browser` on volatile in-memory `deps.ask` + `select` prompts dropped by Remote PWA).
2. `Settings -> General` exposed only a single boolean toggle (`policy.pre_apply_review`), with no per-conversation mode picker or rule management for MCP tools, browser origins, or file tools.
3. `@earendil-works/pi-env@1.10.0` and `NodeExecutionEnv` do **not** provide OS-level process sandboxing (`sandbox-exec`, `bwrap`, Landlock, or network egress proxies). Claiming `"Run commands in sandbox"` or `"Automatically decide if commands run"` without real OS/classifier primitives would be security theater.
4. `app.getPath('userData')` (`openpi.sqlite`, `ssh_known_hosts`, `pi-env-cache`) was not in `HARD_RULES`, and `durableActivity.ts` dropped `needs_input` notifications for subagent conversations absent from `sessionIndex`.

---

## Decision

### 1. Three Honest, Pi-Native Modes (Option A)

| Mode | Composer Label | Honest Description | Default Behavior |
|---|---|---|---|
| `strict` | **Strict** | Ask before shell commands, file edits, external MCP tools, and non-local URLs. | Auto-allows workspace/skill `read` and loopback browser; asks for `write`/`edit` (hunk review), `bash`, `mcp__*`, and non-loopback `openpi.browser`. |
| `scoped` | **Scoped** | Run freely inside the workspace; ask for outside paths, system configs, external MCP tools, and non-local URLs. | Default for both **This computer** (`local`) and **Remote** (`remote`). Auto-allows workspace `read`/`write`/`edit` (unless `preApplyReview` is enabled), `bash` (with `highRisk.ts` + env scrubbing), and loopback browser; asks for `soft`/`scope` paths, `mcp__*`, and non-loopback `openpi.browser`. |
| `yolo` | **YOLO** | Skip confirmation prompts. Hard secret, `.git`, and app data protections still apply. | Skips confirmation prompts (`soft`/`scope`, pre-apply review, `bash`, `mcp__*`, non-loopback `openpi.browser`). |

### 2. Non-Negotiable Hard Invariants (Locked in ALL Modes, Including `YOLO`)

The following invariants are **never** disabled by `YOLO` or composer overrides:
- `HARD_RULES` in `electron/services/protectedPaths.ts` and `electron/pi/durable/policyPath.ts`: `~/.ssh`, `~/.aws`, `~/.kube`, `~/.gnupg`, `.env` / `.env.*`, shell history & auth files, `~/.pi/agent/auth*`, `.git` metadata & objects, `/etc/shadow|passwd|sudoers`, and **OpenPi `userData`** (`openpi.sqlite*`, `ssh_known_hosts`, `pi-env-cache`).
- `HIGH_RISK_COMMAND_PATTERNS` in `electron/services/highRisk.ts` (credential exfiltration, pipe-to-shell, cloud IMDS SSRF, destructive disk/git/rm tripwires).
- CDP `Runtime.evaluate` / `callFunctionOn` ban in `openpi.browser` and `userNavigationAllowed` scheme/credential screening (`file:`, `javascript:`, embedded credentials).
- Explicit `Deny` rules in `permission_rules` (`Deny` > `Ask` > `Allow` > mode default).

### 3. Storage, Inheritance & Remote PWA Boundary

- **Storage:** Global defaults (`policy.mode.local`, `policy.mode.remote`) and `permission_rules` live exclusively in main-owned `openpi.sqlite` (protected by `HARD_RULES`). Never store `Allow` rules or `YOLO` overrides inside repo `.pi/` files.
- **Per-conversation override:** Stored durably in `ConversationPolicyDoc` (`scope: 'conversation'`) and inherited by forks and task-owned subagents on creation (`HarnessOptions.conversationCreated`).
- **Remote PWA boundary:** The phone remains an untrusted renderer. Policy mutation endpoints stay denied (`501` in `electron/remote/allowlist.ts`). Remote gate approvals are strictly one-shot (`remember: false`, `rememberScope: 'once'`), and non-hunk permission gates bridge with `payload: undefined` so `pwa/GateCards.tsx` renders binary Approve/Deny cleanly.

### 4. Phase 1 vs Phase 2 Scope

- **Phase 1 (this implementation):** Honest modes (`Strict` / `Scoped` / `YOLO`), `userData` hard protection, local `bash` env scrubbing, remote symlink canonicalization, subagent `needs_input` roll-up fix, unified `openpi.policy` + `openpi.review` + durable `openpi.browser` `parkAtGate` pipeline with parallel-gate promotion wakeup, SQLite rule store (`mcp_tool`, `browser_url`, `file_read`, `file_write`), Composer `<PermissionPicker />`, and Settings -> General -> Permissions UI.
- **Phase 2 (separate future track — Real OS Sandboxing):** Implement `SandboxedExecutionEnv` wrapping `ExecutionEnv.exec` via `argv` (never string-wrapping in `BashPrepare`) with macOS `sandbox-exec` / Linux `bwrap`/Landlock + local HTTP/CONNECT egress proxy, or adopt upstream `@earendil-works/pi-env` sandboxing once available. Only unlock `"Sandboxed"` UI copy when the OS sandbox probes healthy and fails closed.
