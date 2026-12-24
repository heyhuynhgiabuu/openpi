# Coca ADE Architecture

- **Date:** 2026-12-25
- **Status:** Accepted
- **Baseline:** `v0.13.0` (`da352fc`)
- **Related:** [2026-12-25-coca-ade-roadmap.md](../plans/2026-12-25-coca-ade-roadmap.md), [2026-12-24-macos-sandbox-and-secret-proxy.md](2026-12-24-macos-sandbox-and-secret-proxy.md), [2026-12-15-permission-modes.md](2026-12-15-permission-modes.md)

This document defines the target product boundaries, UX split, minimal architecture, remote-access/preview security design, permission tiers, and clean-slate `openpi` → `coca` cutover for Coca.

---

## 1. Product Boundary & Ecosystem Priority

Coca and Pot are strictly non-overlapping products run by the same owner:

| Dimension | `coca` (`coca.hbuu.tech`) | `pot` (`pot.hbuu.tech`) |
|---|---|---|
| **Role** | **ADE** — 24/7 coding-agent cockpit running on Mac (`127.0.0.1:8788`) behind Cloudflare Tunnel + Zero Trust | **Personal Jarvis** — non-tech daily assistant for life, knowledge, web, and vault tasks |
| **Default isolation** | Native Mac toolchain + Seatbelt (`strictHomeReads` ON); Gondolin micro-VM opt-in for untrusted/shared execution | Micro-VM by default |
| **Core primitives** | Workspaces, Git worktrees, split/unified diff, hunk keep/revert, persistent PTY, session tree/fork, live dev preview | Chat/voice, briefings, connectors/vault, ephemeral mini-apps |
| **Approval cadence** | Dev Autopilot: silent inside workspace; gate on external writes, soft paths, and isolation boundaries | Guardian: tight approval before web writes, messaging, or vault access |
| **iPhone role** | One-handed triage, steer, review, approve, and preview | Conversational/voice daily companion |

**Ecosystem priority:** Apple-first (**macOS desktop cockpit + iOS 390px companion**), plus Web/PWA on secondary computers. Windows and Android are deferred.

---

## 2. Current-State Diagnosis (`v0.13.0`) & Upstream `earendil-works/pi` Verdict

### Preserved strengths (do not rewrite)
- Single unified SQLite DB via `node:sqlite` (`@earendil-works/chord/sqlite/node`, WAL, `PRAGMA quick_check(1)`, quarantine) in `server/services/unifiedDb.ts` and `server/session/sessionMigration.ts`.
- `MultiDurableHarness` (`server/pi/durable/multiHarness.ts`) on `@earendil-works/pi-durable@1.10.0` (zero Electron, zero `pi-coding-agent`), durable `parkAtGate` approvals (`server/pi/durable/uiGate.ts`), `coca.artifact`, `coca.search` FTS5, subagents v2, and `pi-env` SSH remote workspaces.
- Fail-closed HTTP pipeline (`server/remote/server.ts`), RS256 Cloudflare Access JWT verifier (`daemon/cfAccess.ts`), macOS Seatbelt + opt-in `strictHomeReads` (`server/services/macosSandbox.ts`, `server/services/macosSandboxStrictHome.ts`), Linux `bwrap`, DNS-pinned egress proxy, `protectedPaths.ts`, and `envScrub.ts`.
- Keepalives already beat Cloudflare's 100s idle timeout: SSE `15s` (`server/remote/sse.ts:32`) and PTY WS ping `30s` (`daemon/ptyWsSession.ts:12`); `src/lib/daemon/cfAccessResponse.ts` catches `opaqueredirect`/`3xx` and `403 cf_access_invalid` without wiping the device token.

### Five structural bottlenecks
1. **Electron preload ghost + dead Git worktrees:** UI still adapts through `window.openpi` (`src/lib/ipc/api.ts`, 14 `src/lib/daemon/webOpenPi*.ts` shims, `webOpenPiStubs.ts`), while `server/remote/allowlist.ts` maintains duplicate legacy REST routes (`server/remote/daemonHandlers.ts`) alongside `/api/rpc/:method`. `src/lib/daemon/webOpenPiAdapter.ts:159` hardcodes `canCreateWorktree: false` and `daemon/rpc/sessionMethods.ts` omits worktree creation, leaving `server/git/worktree.ts` and `session_worktrees` unreachable in Web mode.
2. **Mac ↔ iPhone continuity breaks in 5 places:**
   - Review seen state sits in `localStorage` (`openpi:review-seen:v1`, `src/lib/reviewSeenStorage.ts:3`).
   - Last-turn agent review lives in daemon RAM (`changes = new Map()`, `server/services/agentReviewStore.ts:44`), with dead `AgentReviewWindowLike` Electron code.
   - PTY WebSocket close kills the shell immediately (`daemon/ptyWsSession.ts:90`, `138-139`) — lock/roam kills dev servers and test watchers.
   - Dual SSE streams per tab (`/api/events` + `/api/conversations/:id/events`) lack `id:`/`Last-Event-ID`, and `src/lib/daemon/sseStream.ts` lacks `visibilitychange`/`pageshow`/`online` wake-up and a silence watchdog.
   - Zero push delivery when iOS PWA is backgrounded/locked despite durable `notification_events` (`server/session/notificationStore.ts`).
3. **Mobile 390px is a CSS-shrunk desktop IDE:** `src/App.tsx`, `TopBar.tsx`, `SessionSubHeader.tsx`, `AppRail.tsx`, and `src/styles/mobile.css` cram desktop tabs, ~10 header actions, split diff, terminal drawer, and 11-tab Settings onto 390px. Zero `window.visualViewport` handling breaks fixed docks/dropdowns when the iOS keyboard opens (`src/styles/mobile.css:225`).
4. **Remote access & auth friction:** Enabling CF Access blocks even direct `127.0.0.1` Mac access (`server/remote/server.ts:127`, `docs/guides/cloudflare-access.md:45`). `FileSessionStore` (`daemon/fileSession.ts:36`) is RAM-only (30-min TTL, breaking previews/files across restarts). Authorization is one global boolean `isControlEnabled()` (`daemon/rpc/dispatcher.ts:47`) with no per-device roles.
5. **Missing Live Dev Preview + weak `scoped` defaults:** `coca.artifact` enforces `connect-src 'none'`; there is no safe remote path to view real dev servers (`localhost:3000`/`5173`) from iPhone, and both `strictHomeReads` and `sandboxNetworkEgress` default `false`.

### Comparison vs upstream `earendil-works/pi` (`pi-roam`, `pi-durable`, `pi-env`, `gondolin`)

| Bucket | Decisions |
|---|---|
| **Adopt 100%** | `pi-durable` + `Chord` durability; Control Plane vs pluggable `ExecutionEnv` (local Seatbelt/`bwrap`, SSH `pi-env`, future Gondolin `libkrun`); Gondolin placeholder secret injection & host-mediated egress allowlist; per-device Control Plane roles (`owner` / `operator` / `viewer`). |
| **Invert / tighten** | Default macOS Seatbelt `strictHomeReads` ON (after toolchain check); never hot-reload agent-authored code into the privileged host daemon (keep `coca.artifact` opaque-origin iframes + explicit trust gates for extensions); never share host Seatbelt across users (shared links = read-only `viewer`; shared interactive execution hard-requires Gondolin micro-VM). |
| **Drop completely** | Process-per-session agent worker split (zero OS security isolation under the same UID; adds IPC/`SQLITE_BUSY`/RAM overhead — isolate **only PTYs** in a zero-SQLite `pty-host` child process for fault isolation); "everything is a hot-reloaded plugin / self-modifying OS" (belongs in `pot`/playground); multi-tenant family/org spaces. |

---

## 3. Device-Specific Product & UX/DX Specification

### macOS Desktop ADE (`> 768px`)
- Workspace-grouped multi-session sidebar with `Needs Attention` / `Running` / `Worktree` status and 1-click worktree session creation (`~/.coca-worktrees/`).
- Conversation with `TurnWorklog`, `StepsCard`, Orchestrator handoffs, subagent split inspector, `/map` session tree/fork, and docked approval/question cards.
- Split diff review (`@pierre/diffs`) switching between `Git changes` and `Last turn changes`, synced `Since-Last-Seen`, hunk keep/revert, and inline line comments.
- Persistent multi-tab PTY bottom drawer backed by `pty-host` (survives reloads and daemon restarts) with selection-to-composer (`⌘L`).
- Command Palette (`⇧⌘P`) with file search, FTS5 session recall (`coca.search`), session/workspace/branch jumps, and Git/Review actions.
- Inline sandboxed `coca.artifact` preview plus top-level launch for separate-origin Live Dev Preview.

### iOS Mobile Companion (`<= 768px`, dedicated `MobileShell.tsx` for 390px)
Build a dedicated mobile shell sharing state/hooks — not desktop CSS overrides — with 4 core surfaces:
1. **Inbox / Sessions (default):** Grouped by action priority (`Needs You` with inline approval, `Running` with live step + elapsed time, `Ready to Review`, `Recent`). Pull-to-refresh forces snapshot resync; swipe actions for Pin / Archive / Mark read.
2. **Live Run & Steer:** 1-line header (`←`, session title + branch/worktree badge, `Diff (+N/-M)` chip, `⋯`). Body renders compact `TurnWorklog`, `StepsCard`, and streamed response. Bottom area binds to `window.visualViewport` for thumb-zone Approval/Question cards and a compact 1-line auto-expanding composer (`Steer` / `Follow-up` / `Abort`, attachment chip, quick model/permission sheet).
3. **Unified Diff Review:** Strictly 1-column unified diff (never split), bottom-sheet file switcher, synced `New`/`Updated` badges, thumb-zone `Keep` / `Revert` / `Mark Seen` / `Prev-Next`, and tap-line note back to agent.
4. **Preview & Logs:** Full-screen `coca.artifact`, top-level Safari button for Live Dev Preview (avoids cross-origin iframe ITP breakage), and read-only PTY/test tail (optional keyboard attach for short commands).

**Deliberately excluded on mobile (390px):** horizontal `TopBarSessionTabs`, 10-control `SessionSubHeader`, 2-column split diff, CodeMirror 6 editing and full FileTree, full multi-tab interactive PTY, DAG `/map` graph, and 11-tab desktop Settings modal (mobile exposes only connection status, push toggle, quick permission mode, and unpair).

---

## 4. Target Architecture (3 Layers + 1 Contract)

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Layer 3: Adaptive Clients (render-only, zero local authority)           │
│  • Web/PWA (src/): DesktopShell (>768px) + MobileShell (<=768px)        │
│  • Future: Thin Native SwiftUI (iOS first, macOS second) — no Capacitor │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
═══════ Contract (HTTP RPC + 1 Multiplexed SSE + PTY WS + Files) ══════════
  • RPC: POST /api/rpc/:method (Zod strict; curated ~15–20 Codable DTOs
    for future Swift — do not auto-codegen full Zod v3 schemas)
  • Single SSE: GET /api/v1/events?cursor=<bootId:seq>&conv=<id>
    (id:, Last-Event-ID, RAM ring buffer replay, resync reset frame)
  • PTY Attach WS: WS /api/v1/pty/:ptyId/attach (detach != kill)
  • Files/Artifacts: /api/files/* (DB-backed coca_file_session cookie)
  • Push: POST /api/rpc/push.subscribe (Web Push VAPID now; APNs later)
════════════════════════════════════╪══════════════════════════════════════
                                    │
┌───────────────────────────────────▼─────────────────────────────────────┐
│ Layer 2: Coca Control Plane (daemon/ + server/)                         │
│  • Dual Ingress:                                                        │
│      (1) Tunnel 127.0.0.1:8788 — CF Access RS256 mandatory + Bearer     │
│      (2) Mac Local Listener — Unix socket 0600 (or loopback             │
│          127.0.0.1:8789 with trustProxy: false), never tunneled         │
│  • Auth: global controlEnabled AND device role (owner|operator|viewer)  │
│  • EventHub: RAM ring buffer keyed by bootId:seq (no WAL token writes)  │
│  • Continuity Store (coca.sqlite): sessions, worktrees, notifications,  │
│    file_sessions, review_seen_state, agent_review_changes (metadata +   │
│    bounded disk spill for large blobs), push_subscriptions              │
│  • Host Git/Worktrees (~/.coca-worktrees/ outside dataDir), FTS5, keys  │
│  • `pty-host` child process (zero SQLite, Unix socket IPC): survives    │
│    network drops & daemon restarts; RAM-only bounded scrollback         │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼─────────────────────────────────────┐
│ Layer 1: Durable Agent Brain & Pluggable ExecutionEnv (server/pi/)      │
│  • Single MultiDurableHarness on @earendil-works/pi-durable             │
│  • Out-of-band ToolTask.beforeTool + durable parkAtGate                 │
│  • ExecutionEnv: (1) Local Seatbelt/bwrap, (2) SSH pi-env,              │
│    (3) Gondolin libkrun micro-VM (Phase 3)                              │
└─────────────────────────────────────────────────────────────────────────┘
```

### Continuity strategy (Mac ↔ iPhone)
- **Durable state in `coca.sqlite`:** `file_sessions` (SHA-256 cookie hashes + TTL preserving instant revocation on logout/revoke/restart), `review_seen_state`, `agent_review_changes` (metadata in SQLite, large content capped or spilled to bounded disk files to protect WAL size), `notifications`, `worktrees`, and `push_subscriptions`.
- **Ephemeral state strictly in RAM:** SSE event ring buffer (`bootId:seq`, never writing token deltas to SQLite WAL) and PTY scrollback ring buffer inside `pty-host` (never persisting typed passwords/tokens to SQLite). If `bootId` changes or cursor falls out of the ring buffer, emit a `resync` frame so clients reload snapshots.
- **iOS wake-up & watchdog:** Attach `visibilitychange`, `pageshow`, and `online` listeners plus a 30s silence watchdog (server sends `: keepalive` every 15s) to abort half-open TCP sockets and reconnect immediately with reset backoff.
- **Push-only Service Worker (`/sw.js`):** Strictly `push` + `notificationclick` (~40 LOC). Zero `fetch` interception or caching (prevents caching CF Access `302` HTML responses). Serve with `Cache-Control: no-store`, sync `worker-src 'self'` in `index.html` and `daemon/webUi.ts`, request permission only on user gesture, send opaque lock-screen payloads (no diffs/commands/paths), and suppress push for 5–10s when an SSE client is actively focused.

### Remote access (`coca.hbuu.tech`) & safe Live Dev Preview
- **Tunnel + Access:** Run `cloudflared tunnel --protocol http2` to `http://127.0.0.1:8788` (`docs/guides/cloudflare-access.md:17`). Protect with a Cloudflare Access Self-Hosted App (24h–7d personal session duration + passkey/SSO, plus optional "Authenticate with Cloudflare One Client" on owned WARP devices). Do not ship Service Tokens inside the browser PWA, and do not switch to pure WARP private networking (breaks public TLS required for iOS PWA manifest and Web Push).
- **Direct Mac access (no CF hop):** Never bypass CF Access on port `8788` — `cloudflared` also connects from `127.0.0.1`, and `daemon/httpOrigin.ts:79` skips `checkRequestHost` when `trustProxy === true`. Expose a **second non-tunneled listener**: Unix socket `0600` in a `0700` dir (matching `daemon/runtime.ts:55`) or a separate loopback listener (`127.0.0.1:8789`, `trustProxy: false`, enforcing `Host` + `Origin` + `Sec-Fetch-Site` + Bearer).
- **Live Dev Preview (strict origin separation):** Never proxy `localhost:3000` under `coca.hbuu.tech/api/preview/...` (same-origin XSS steals device tokens). Use a **single-level** hostname (`preview-coca.hbuu.tech` or `p-<slug>.hbuu.tech` so Cloudflare Universal SSL covers it without ACM), protect with its own CF Access app (host-only cookie, never `Domain=.hbuu.tech`), strip `Cookie`, `Authorization`, and `Cf-Access-Jwt-Assertion` upstream, restrict targets to registered dev ports (hard-block daemon ports `8787`/`8788` and IMDS), rewrite `Host`/`Origin` for HMR WebSockets, and open top-level (`target="_blank"`) to avoid iOS WebKit ITP iframe cookie drops.

---

## 5. Developer Security & Permissions Model

**Critical kernel invariant:** `server/services/macosSandbox.ts:150` blocks all writes to `.git` from agent `bash`. Never relax `.git` writes (writable `.git/hooks/` or `core.fsmonitor` yields immediate Seatbelt escape on the next host `git` call). Likewise, regex checks in `server/services/highRisk.ts` are defense-in-depth tripwires only — not security boundaries. Enforce external-write gates at the credential, egress, and host-broker boundaries.

| Tier | Scope | Mechanism (`Dev Autopilot` default) |
|---|---|---|
| **0 — Silent dev** | Workspace/worktree file edits, tests, builds, lint, `git status/diff/log` | Runs automatically; macOS Seatbelt confines writes and enables `strictHomeReads` (after toolchain check; document `gh` / Keychain CLI host-broker boundary). |
| **1 — One-tap gate** | Outside-workspace paths, soft protected files (`.zshrc`, `.pi/*`, `MEMORY.md`), first-time MCP calls, host-brokered `git commit` / `push` / `gh pr merge` / `npm publish` | Durable `parkAtGate` card on Mac + iPhone (with push if locked); conversation-scoped remember where safe. |
| **2 — Hard deny** | `.env*`, `~/.ssh`, `~/.aws`, `~/.kube`, `~/.coca`, `coca.sqlite`, `master.key`, `bash` writes to `.git`, IMDS SSRF, `highRisk.ts` tripwires | Kernel Seatbelt/`bwrap` + `evaluateHardPolicy` unconditional block (including YOLO). |
| **3 — Hardware VM** | Untrusted repos, autonomous secret-placeholder runs, or any shared interactive execution | `@earendil-works/gondolin` (`libkrun` on Apple Silicon): mounted worktree only, host egress allowlist, placeholder secret injection. |

**Per-device roles (AND-ed with global `controlEnabled` kill switch):**
- `owner` — full control (mutate RPC, PTY tickets, Git actions, device/permission/secret management).
- `operator` — chat, steer, gate approval, diff review; no device/secret/permission admin.
- `viewer` — strictly read-only (sessions, diffs, artifacts); zero mutate RPC, zero PTY tickets, zero gate resolution.

---

## 6. Clean-Slate `openpi` → `coca` Cutover Rules

Because Coca is single-user pre-1.0, compatibility layers and DB migrations carry negative value. `PR 0b` executes one clean-slate cutover (resetting local state takes ~2 minutes):

- **Rename to `coca` (single clean v1 baseline):**
  - `openpi.sqlite` → `coca.sqlite` (single v1 schema; delete `ADDITIVE_COLUMNS` and legacy migrations).
  - `openpi-key-id:` → `coca-key-id:`, `openpi_file_session` → `coca_file_session`, `openpiVersion` → `cocaVersion`.
  - `openpi:web:*` → `coca:web:*` (drop `openpi:review-seen:v1` once SQLite review-seen lands).
  - Durable extension/doc kinds `openpi.policy*`, `openpi.ui_gates.pending`, `openpi.subagents*`, `openpi.web`, `openpi.ask` → `coca.*`.
  - Worktrees: branch `coca/<shortId>`, default directory `~/.coca-worktrees/` (strictly **outside** `COCA_DATA_DIR` to preserve `daemon/workspaceGuard.ts:59` and `hardProtectedRoots` at `daemon/runtimeStores.ts:58`).
  - Env vars: `COCA_*` only in `daemon/envVars.ts`; remove `openpi` CLI alias and `coca migrate` from `~/.openpi-daemon`. Keep one-way Pi CLI JSONL v3 import (reads upstream `~/.pi/agent/sessions/`).
- **Mandatory security exceptions (DO NOT delete):**
  1. Keep `OPENPI_*` in `server/services/envScrub.ts` strip lists so stale shell profiles cannot leak secrets into agent shells.
  2. Keep `~/.openpi-daemon` and `~/Library/Application Support/OpenPi` in `knownProtectedDataRoots` (`daemon/hostConfig.ts:105-118`) while legacy directories may still exist on disk.
- **Internal TS symbols:** Strangle/rename `window.openpi`, `src/lib/daemon/webOpenPi*.ts`, and `startOpenPiDaemon` incrementally during Phases 1–2 rather than mixing a 336-file churn PR into the storage cutover.
