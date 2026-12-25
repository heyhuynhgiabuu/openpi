# Coca ADE Implementation Roadmap

- **Date:** 2026-12-25
- **Status:** Approved Plan
- **Architecture:** [2026-12-25-coca-ade-architecture.md](../decisions/2026-12-25-coca-ade-architecture.md)
- **Target Baseline:** `v0.13.0` (`da352fc`)

Ordered PR plan prioritizing continuity, security boundaries, and real daily engineering ROI. Each slice ships behind `npm run format && npm run lint && npm run typecheck && npm run build && npm test && npm run smoke:daemon` plus relevant Chromium E2E checks.

---

## PR Sequence

### PR 0a — Architecture Docs & `AGENTS.md` Unlock
- **Scope:** Commit [2026-12-25-coca-ade-architecture.md](../decisions/2026-12-25-coca-ade-architecture.md) and this roadmap; update `AGENTS.md` to lift legacy compatibility invariants (`openpi.sqlite`, `KEY_ID_HASH_DOMAIN`, `FILE_SESSION_COOKIE_NAME`, `localStorage` keys, `backupManifestSchema.openpiVersion`).
- **Acceptance:** Docs approved; `AGENTS.md` matches the clean-slate `coca` rules while preserving the two security exceptions (`envScrub.ts`, `knownProtectedDataRoots`).
- **Depends on:** none.

### PR 0b — Clean-Slate `openpi` → `coca` Cutover (Storage, Cookie, Env, Doc Kinds)
- **Scope:**
  - Rename `openpi.sqlite` → `coca.sqlite` across all callers (`daemon/backupManifest.ts:13`, `daemon/runtimeStores.ts:59`, etc.) with a single clean v1 schema in `server/session/sessionMigration.ts` (delete `ADDITIVE_COLUMNS`).
  - Delete `daemon/migrateCore.ts`, `daemon/cli/migrateCommand.ts`, `coca migrate`, `OPENPI_USAGE`, and the `openpi` CLI alias (`package.json`, `scripts/install-cli-shim.mjs`); read `COCA_*` only (`OPENPI_REMOTE_HOST`/`PORT`, `OPENPI_BIN_DIR`, `OPENPI_SHELL`, `OPENPI_E2E_DURABLE`) and drop `openpi-master-key` fallback in `daemon/envVars.ts:41`.
  - Rename `KEY_ID_HASH_DOMAIN` → `coca-key-id:` (`daemon/credentialCipher.ts`), `KEY_AAD` → `coca-backup-key-v1` (`daemon/backupCrypto.ts:7`), `FILE_SESSION_COOKIE_NAME` → `coca_file_session` (`daemon/fileSession.ts`), `openpiVersion` → `cocaVersion` (`daemon/backupManifest.ts`).
  - Rename UI/policy/proxy/shell/wire literals (including coupled sites): `openpi:web:*` → `coca:web:*`, `openpi-active-theme-vars` (`src/lib/themeApply.ts:19`), `openpi-keybindings` (`src/lib/keybindings.ts:78`), `openpi-preview` (`server/services/previewPolicy.ts:6`), **`openpi-app-data` → `coca-app-data` in both `server/services/protectedPaths.ts:163` and `server/pi/durable/policyFileEval.ts:67`**, **`server/services/highRisk.ts:37` matching both `Coca/coca.sqlite` and legacy `OpenPi/openpi.sqlite`**, proxy Basic auth username `openpi` (`server/services/egressProxy.ts:189`, `server/services/macosSandboxNetwork.ts:48`), `X-OpenPi-Blocked-Host` (`egressProxy*.ts`), `$OPENPI_USER_DATA` (`diagnosticsBuilder.ts`), **`OPENPI_TERMINAL` / `OPENPI_USER_ZDOTDIR` in both `server/services/ptyShellIntegration.ts` and `server/pi/durable/remoteEnvManager.ts:237`**, `__openpi_emit_prompt_marker` / `~/.cache/openpi/shell-integration`, `openpi-ssh-${safe}`, and temp-file prefixes (`openpi-session-export-`, `openpi-sb-`, `openpi-sb-probe-`, `openpi-bwrap-probe-`, `openpi-commit-`, `openpi-hunk-`).
  - Rename all durable extension/doc/entry/header kinds → `coca.*`: `openpi.policy*`, `openpi.ui_gates.pending`, `openpi.ui_gate.response`, `openpi.review`, `openpi.subagents*`, singular `openpi.subagent.*` (`settled`/`anchor`/`foreground`/`stop`/`wake`), `openpi.orchestrator*` (+ `section('openpi-orchestrator', ...)`), `openpi.web`, `openpi.ask`, `openpi.bash`, `openpi.mcp*` (`mcpTransport.ts:85`, `mcpNaming.ts:27`, `durableMainInput.ts:76`), `openpi.customizations`, `openpi.workspace.env`, `openpi.session_name`, `openpi.branch`, `openpi.durable`.
  - Switch worktree branch naming to `coca/<shortId>` and default root to `~/.coca-worktrees/` (`server/git/worktree.ts`), strictly outside `COCA_DATA_DIR`.
  - **Keep (2 security exceptions + upstream import):** `OPENPI_*` stripping in `server/services/envScrub.ts` plus unconditional erasure (without reading) of `OPENPI_MASTER_KEY` / `OPENPI_BACKUP_PASSPHRASE` in `daemon/envVars.ts:63-82`, legacy paths (`legacyDefaultDataDir` across macOS/Linux/Windows + `~/.openpi-daemon`) in `knownProtectedDataRoots` (`daemon/hostConfig.ts:86-118`), and upstream Pi CLI JSONL v3 import (`~/.pi/agent/sessions/`).
  - **Explicitly deferred (not in `PR 0b`):** `openpi:review-seen:v1` (`src/lib/reviewSeenStorage.ts:3`, retired in `PR 1b`), `daemon/cli/serviceLegacy.ts` (`com.openpi.daemon` / `openpi-daemon.service`, retained for `uninstall --legacy` / `doctor`), internal UI/IPC/DOM/CSS/SVG/log literals (`openpi-diff://`, `openpi-tab://`, `openpi-subagent://`, `openpi-preapply-review:`, `src/lib/ipc/channels.ts` `'openpi:*'`, DOM CustomEvents/attrs/SVG IDs, `[openpi:*]` logs), and internal TS symbols (`window.openpi`, `src/lib/daemon/webOpenPi*.ts`, `startOpenPiDaemon`).
- **Acceptance:** All `PR 0b`-scoped storage/cookie/env/doc-kind/coupled-policy identifiers are renamed (only the 2 security exceptions, the explicitly deferred items above, and upstream docs/history remain); full test suite + `smoke:daemon` green.
- **2-minute Mac clean-reset runbook:**
  1. Optional: export any sessions you want to keep before stopping.
  2. `coca stop`, back up or remove old `~/.coca/openpi.sqlite*` and `~/.coca/daemon.json` if incompatible (keep `~/.coca/master.key` in place).
  3. Reuse the existing `~/.coca/master.key` (run `coca key init` **only** if no key file exists), run `coca config set keyFile "$HOME/.coca/master.key"` if `daemon.json` was removed or lacks `keyFile`, and run `coca config set controlEnabled true` if you want paired devices to send prompts (default is monitoring-only). Re-add provider keys via `coca auth set-key <provider>` and re-register workspaces via `coca workspace add <path>`.
  4. `coca service restart`, re-pair Mac and iPhone with `coca pair --qr --url https://coca.hbuu.tech`.
- **Depends on:** PR 0a.

---

### Phase 1 — Continuity & Core ADE Repair (strict dependency order)

#### PR 1a — Device Roles, Multiplexed SSE, Wake-Up Watchdog & DB File Sessions
- **Scope:**
  - Add `role` (`owner` | `operator` | `viewer`) to `remote_devices` (`server/remote/devices.ts`), enforced across **all three** entry surfaces: (a) `daemon/rpc/dispatcher.ts` + `server/remote/serverRpc.ts` (add `'admin'` access level separating `owner` vs `operator` for device/secret/permission admin; block `viewer` on `gate`/`mutate`/`admin`; keep global `controlEnabled` kill switch on `mutate`/`admin` so `v0.13.0` monitoring-mode gate approvals & structured `ask_question` options remain enabled when `controlEnabled === false`), (b) ticket minting in `server/remote/server.ts` (`pty-ticket`, `upload-ticket`, `attachment-ticket` — block `viewer`) **plus role re-check / ticket invalidation on redemption** (`daemon/ptyWs.ts`, `upload`/`attachment` PUT handlers), and (c) non-RPC legacy REST handlers (`server/remote/handlers.ts`, `server/remote/daemonHandlers.ts`) until removed in `PR 1e`.
  - Add single multiplexed `GET /api/v1/events?cursor=<bootId:seq>&conv=<id>` in `server/remote/sse.ts` backed by a **RAM** ring buffer (never writing token deltas to SQLite WAL) with `id:`, `Last-Event-ID`, and `resync` reset frame.
  - Upgrade `src/lib/daemon/sseStream.ts` with `visibilitychange`, `pageshow`, `online` listeners and a 30s silence watchdog (reset backoff on wake).
  - Persist SHA-256 hashes + TTL of `coca_file_session` in `coca.sqlite` (`daemon/fileSession.ts`) so previews/files survive restarts while keeping instant revocation on logout/device revoke.
- **Acceptance:** Revoking a `viewer` or restarting daemon immediately invalidates revoked cookies while keeping valid ones alive; background/sleep wake recovers stream without stalling; cursor overflow triggers clean snapshot `resync`.
- **Depends on:** PR 0b.

#### PR 1b — SQLite Continuity for Review State
- **Scope:**
  - Move `reviewSeenStorage.ts` state into `review_seen_state` table in `coca.sqlite` (retire `openpi:review-seen:v1` / `localStorage` source of truth).
  - Move `server/services/agentReviewStore.ts` metadata into `agent_review_changes` in `coca.sqlite`; cap or spill large `beforeContent`/`afterContent`/`diff` blobs to bounded files on disk so WAL stays small.
  - Delete dead `AgentReviewWindowLike` / `webContents.send` remnants.
- **Acceptance:** Marking a file seen on Mac immediately reflects on iPhone; daemon restart preserves last-turn review items without bloating `coca.sqlite-wal`.
- **Depends on:** PR 1a.

#### PR 1c — Restore Git Worktrees on Daemon RPC & Web UI
- **Scope:**
  - Ensure managed worktrees live under `~/.coca-worktrees/` (outside `COCA_DATA_DIR`, preserving `daemon/workspaceGuard.ts:59` and `registerHardProtectedRoots(...)` at `daemon/runtimeStores.ts:58` feeding sandbox `hardProtectedRoots`).
  - Wire `sessions.createWorktree` RPC in `daemon/rpc/sessionMethods.ts` (owner/operator only); flip `canCreateWorktree: true` in `src/lib/daemon/webOpenPiAdapter.ts`.
  - Verify `server/services/macosSandboxStrictHome.ts` allows reading parent `<repo>/.git/worktrees/<id>` metadata while keeping `.git` writes denied.
- **Acceptance:** Creating a worktree session works end-to-end from Web/macOS UI; dirty-safe cleanup holds; Seatbelt still blocks `.git` writes.
- **Depends on:** PR 1b.

#### PR 1d — Detached `pty-host` Child Process & Persistent PTY
- **Scope:**
  - Extract a minimal zero-SQLite `pty-host` child process communicating over a `0600` Unix socket in a `0700` dir so daemon restarts, V8 OOMs, or SQLite errors do not kill running shells/dev servers.
  - Expose `WS /api/v1/pty/:ptyId/attach` with detach-on-close semantics and a bounded RAM-only scrollback ring buffer (never persisted to SQLite).
  - Enforce `role !== 'viewer'` before minting PTY tickets.
- **Acceptance:** Closing/locking iPhone or restarting `coca` daemon keeps a long-running test/dev server alive and reattaches with intact scrollback; `viewer` gets `403`.
- **Depends on:** PR 1a.

#### PR 1e — Legacy REST Cleanup & Direct Mac Local Listener
- **Scope:**
  - Remove dead legacy REST routes (`/api/events`, `/api/session/*`, `/api/gates*`, `/api/conversations`, `/api/conversations/:id/*`, plus audit/remove legacy read routes `/api/session-list`, `/api/turn-changes`, `/api/workspaces`, `/api/models`, `/api/providers` in `server/remote/allowlist.ts:136-139,192`) from `server/remote/allowlist.ts`, `server/remote/handlers.ts` (prompt/steer/follow-up/abort/gates), and `server/remote/daemonHandlers.ts` (`conversation-create`/`conversation-model` only — **keep `createConversationCreateLimiter`**, imported by `daemon/rpc/sessionMethods.ts:3`) once `src/lib/daemon/daemonClient.ts` uses `/api/v1/events`.
  - Add a **second non-tunneled listener** for direct Mac access: `http://127.0.0.1:8789` (`trustProxy: false`, preserving `Host` + `Origin`/`Sec-Fetch-Site` on `POST`/WS/`PUT` via `server.ts`, `ptyWs.ts`, `serverTickets.ts`, and `Host` + Bearer/cookie + `/api/files*` `Sec-Fetch-Site` on `GET`/`HEAD`; separate browser origin with its own pairing token/push subscription) for Mac browsers, and optional Unix socket `0600` for CLI/native helper IPC only — never bypass CF Access on the tunneled port (default `8787`, host port `8788`).
- **Acceptance:** All routes in `allowlist.ts` have live callers or tests; Mac direct browser access works without CF Access round-trips while the tunneled port stays fail-closed behind RS256 CF Access.
- **Depends on:** PR 1a (and REST caller audit).

---

### Phase 2 — True 390px iOS Companion, Push & Dev Autopilot Defaults

#### PR 2a — Dedicated `MobileShell.tsx` (`<= 768px`) + `visualViewport` Engine
- **Scope:** Implement the 4 mobile surfaces defined in the architecture doc (Inbox Triage, Live Run & Steer, Unified Diff Review, Preview & Logs) with `window.visualViewport` keyboard anchoring; keep desktop shell untouched above `768px`.
- **Acceptance:** Zero horizontal overflow, zero keyboard occlusion of docks/composer/bottom sheets at 390×844 on iOS Safari and standalone PWA; desktop E2E remains green.
- **Depends on:** PR 1a, PR 1b.

#### PR 2b — Push-Only Service Worker (`/sw.js`)
- **Scope:**
  - Add `/sw.js` (~40 LOC: `push` + `notificationclick` only, zero `fetch` interception/caching) to `server/remote/allowlist.ts` and `daemon/webUi.ts` (`Cache-Control: no-store`).
  - Add explicit `worker-src 'self'` synced in `index.html` and `daemon/webUi.ts`.
  - Add `push_subscriptions` table in `coca.sqlite`, encrypted VAPID keys, `push.subscribe` RPC, opaque lock-screen payloads, and 5–10s suppression while an SSE client is actively focused.
- **Acceptance:** Installed iOS 16.4+ PWA receives approval/completion notifications while locked without leaking diffs/commands; zero stale `302` HTML caching possible.
- **Depends on:** PR 1a, PR 2a.

#### PR 2c — Default `strictHomeReads` ON & Device Role / Viewer Link UI
- **Scope:**
  - Flip `policy.sandbox_strict_home_reads` default to `true` on macOS after verifying real workspaces (including `~/Documents` repos and worktrees); document that `gh`/Keychain-backed CLIs stay outside agent `bash` and route through host actions.
  - Add Device Role management UI (`owner` / `operator` / `viewer`) and read-only Scoped Viewer Link minting.
- **Acceptance:** Default new local sessions pass kernel deny checks on personal folders while keeping builds/tests green; `viewer` links cannot mutate, mint PTYs, or resolve gates.
- **Depends on:** PR 1a, PR 1c.

---

### Phase 3 — Safe Live Dev Preview, Gondolin Micro-VM & Thin Native Apple Shell

#### PR 3a — Separate-Origin Live Dev Preview (before SwiftUI)
- **Scope:** Route registered dev servers through **per-app single-level** hostnames (`p-<slug>.hbuu.tech`, avoiding both second-level Universal SSL gaps and cross-app origin bleed) with a dedicated CF Access app (host-only cookie), stripping `Cookie`/`Authorization`/`Cf-Access-*` upstream, **stripping/rejecting `Domain=` on downstream `Set-Cookie` headers** to prevent sibling-subdomain cookie tossing into `coca.hbuu.tech`, dynamically blocking **all active bound daemon listener ports** (default `8787`, tunnel port `8788`, direct loopback `8789`, or any configured port) plus IMDS, rewriting `Host`/`Origin` for HMR WS, and opening top-level (`target="_blank" rel="noopener noreferrer"`).
- **Acceptance:** Dev server JS cannot read Coca device tokens or cookies; HMR works on Mac and iPhone; unregistered ports fail closed.
- **Depends on:** PR 1e, PR 2a.

#### PR 3b — Gondolin `libkrun` `ExecutionEnv` Backend
- **Scope:** Add opt-in `@earendil-works/gondolin` backend implementing `ExecutionEnv` (worktree-only mount, host egress allowlist, placeholder secret injection) for untrusted repos, YOLO runs, and any future shared interactive execution.
- **Acceptance:** Guest sees placeholder tokens only; disallowed hosts fail closed; host secrets never enter guest env/memory.
- **Depends on:** PR 2c.

#### PR 3c — Thin Native SwiftUI Companion (iOS first, macOS second)
- **Scope:** Curate ~15–20 Codable DTOs from the live RPC/SSE contract (no brittle full Zod v3 codegen); build thin SwiftUI shell with `ASWebAuthenticationSession`, Keychain bearer storage, native APNs, Face ID, haptics, and Live Activities. Skip Capacitor.
- **Acceptance:** Shares the exact same `coca` control plane with zero duplicated agent/business logic.
- **Depends on:** PR 1a–1d, PR 3a.

---

## Pre-Implementation Falsifying Checks
Run before opening the corresponding PR:
1. **PR 1c:** Confirm `server/services/macosSandboxStrictHome.ts` allows read access to `<repo>/.git/worktrees/<id>` when worktrees sit in `~/.coca-worktrees/` and `strictHomeReads` is `true`.
2. **PR 1e:** Grep `tests/` and `scripts/` for callers of legacy REST routes in `server/remote/allowlist.ts` before deleting them.
3. **PR 2b:** Confirm CSP sync tests comparing `index.html` and `daemon/webUi.ts` before adding `worker-src 'self'`; verify iOS 16.4+ PWA `notificationclick` query preservation after expired `CF_Authorization` re-login.
4. **PR 2c:** Test `strictHomeReads: true` against real macOS workspaces (Go, Xcode/Swift caches, monorepo root configs, `~/Documents` repos).
5. **PR 3a:** Confirm Cloudflare plan TLS coverage (Universal SSL vs ACM) and CF Access session duration settings for `hbuu.tech`.

---

## Explicit Non-Goals (Do Not Build Now)
- No greenfield rewrite from an empty repo (preserves 2,714 tests, Seatbelt/`bwrap`, egress proxy, durable runtime).
- No one-shot 331-file internal TS symbol rename (`window.openpi`, `webOpenPi*.ts`, `src/`+`daemon/`+`server/`) mixed into `PR 0b`; strangle incrementally.
- No process-per-session agent Node workers (isolate `pty-host` only).
- No hot-reloaded agent-authored plugins inside the privileged host daemon.
- No Jarvis/non-tech features (calendar, email, personal vault, daily voice assistant — owned by `pot`).
- No Capacitor wrapper, Windows/Android native apps, same-origin dev preview proxy, or second-level `*.preview.hbuu.tech` hostnames without ACM.
- No SQLite persistence of SSE token deltas or PTY scrollback.
