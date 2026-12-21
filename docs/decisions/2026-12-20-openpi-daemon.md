# Decision: `openpi-daemon` Headless Architecture (Path B)

- **Date:** 2026-12-20
- **Status:** Accepted — Stage 1 complete (Slices 1A/1B, 1C lock & thin-shell attach, headless lifecycle API, multi-session PWA, and full `src/` Web UI shipped; Phase 9.4 live VPS verification pending)
- **Tracking issue:** [#445](https://github.com/heyhuynhgiabuu/openpi/issues/445)
- **Related:** `ROADMAP.md`, `docs/decisions/2026-12-08-durable-native-architecture.md`, `docs/decisions/2026-12-20-web-tools.md`

## 1. Context & Goal

OpenPi currently ships as a single-user Electron desktop app (`v0.11.1`, plus durable media/tool-search hardening in `#444`). The owner wants Pi running **headless 24/7 on a Mac mini or Linux VPS** with multiple devices (desktop Electron shell, browser, mobile PWA) connecting to the same durable runtime — adopting the backend separation discipline of upstream `apps/p4` (`Pi Roam`) **without** adopting its React UI or multi-user cloud sharing model.

- **Goal:** Extract a standalone pure Node.js (`>= 22.19`) **`openpi-daemon`** process owning SQLite, `MultiDurableHarness`, Git, PTY, settings, permissions, credentials, and authenticated HTTP/SSE/WS endpoints. Turn Electron desktop into a thin shell over the exact same typed client contract used by browser and mobile clients.
- **Non-Goals:**
  - Adopting upstream `apps/p4` React UI, `Things`/invite-link multi-user permissions, or Radius cloud relay.
  - Bundling `ffmpeg` (media/video/PDF stays bash-first on host CLI tools + `read` image viewing).
  - Reverse-bridging a desktop `WebContentsView` (`openpi.browser`) into a remote VPS daemon during Stage 1.
  - Editing `ROADMAP.md` or `STATUS.md` in this RFC PR (`ROADMAP.md:608`'s `"remote IDE/terminal"` non-goal line updates once Slice 1A begins).

## 2. Measured Coupling Baseline (`main` @ `64ade25`)

**Already zero-Electron core:**
- `electron/pi/durable/` — permanently enforced by `tests/durableConfinement.test.ts:17,74,86-99` (includes `#444`'s headless `read` image processor, decoupled `fit-images`, and filtered `tool_search`).
- `electron/services/unifiedDb.ts` — owns `openpi.sqlite` via `node:sqlite` (`@earendil-works/chord/sqlite/node`, single serial queue); only receives the file path from `electron/main.ts:190`.
- `electron/services/credentials/credentialStore.ts` — already defines the Electron-free `CredentialCipher` interface (`isAvailable`, `encrypt`, `decrypt`).
- `electron/remote/` — `node:http` server, explicit `REMOTE_ROUTES` allowlist (`allowlist.ts`), 6-digit pairing, SHA-256 bearer tokens, `SseHub` (`sse.ts`), and static PWA shell serving.

**Remaining `'electron'`-importing surface (`78` of `387` `.ts`/`.tsx` files in `electron/`):**

| Directory / file | Count | Primary Electron APIs |
| --- | ---: | --- |
| `electron/ipc/` | 25 | `ipcMain` / sender-validated RPC transport handlers |
| `electron/services/` | 25 | Desktop shell (`BrowserWindow`, `WebContentsView`, dialogs, menus, `Notification`, `autoUpdater`), `app.getPath`/`getVersion`/`isPackaged`, `localFileProtocol`, `previewProtocol`, `networkProxy` |
| `electron/session/` | 10 | IPC handlers (`webContents.send`), window helpers, and the **1** direct `safeStorage` import (`electron/session/durableMcpOAuth.ts:1`) |
| `electron/preload/` + `electron/preload.ts` | 10 | `ipcRenderer` / `contextBridge` across `12` total preload files (`api.ts` and `sessionReadyReplay.ts` do not import `'electron'`). **0** word-boundary uses of `sendSync`, `webUtils`, `Blob`, `File`, or `ArrayBuffer` |
| `electron/pi/` (outside `durable/`) | 5 | Extension UI host, provider/updater hooks |
| `electron/git/ipc.ts` | 1 | IPC transport wrapper |
| `electron/remote/settingsIpc.ts` | 1 | IPC transport wrapper |
| `electron/main.ts` | 1 | App lifecycle & bootstrap |

`src/` currently contains **`312` lines (`321` occurrences)** referencing `window.openpi` — all async invoke/send/event subscriptions, which makes transport abstraction clean.

## 3. Target Architecture & Module Boundaries

```text
  [ Electron Thin Shell ]   [ Browser Web UI ]   [ Mobile PWA ]
    DesktopShellBridge          (SolidJS)          (SolidJS)
            \                       |                  /
             \----------- DaemonClient (HTTP/SSE/WS) -/
                                    |
                     [ openpi-daemon (pure Node) ]
                 Zero 'electron' imports (CI-enforced)
      MultiDurableHarness | unifiedDb | Git | PTY | Policy | Credentials
```

1. **`daemon/` (zero `'electron'`):** Move headless backend modules progressively out of `electron/services/`, `electron/git/`, `electron/remote/`, and `electron/pi/durable/` into `daemon/` (sharing pure contract types with `src/`). Expand `tests/durableConfinement.test.ts` with a permanent **`zero-electron-in-daemon`** gate.
2. **Split renderer transport (`src/lib/transport/`):**
   - `DaemonClient` — shared by Electron desktop, browser, and mobile PWA. Preserves snapshot-on-subscribe semantics matching `createReplayChannel` (`electron/preload/events.ts:29-45` for `SESSION_READY` and `ARTIFACT_UPDATE`).
   - `DesktopShellBridge` — native dialogs, `revealFile`, `openExternal`, `autoUpdater`, `WebContentsView` (`openpi.browser`), and one-time desktop `safeStorage` migration, exposed via explicit capability negotiation.
3. **Stage 1 `openpi.browser` rule:** Active only when Electron connects to its local daemon; explicitly reported unavailable/disabled when connected to a remote VPS daemon.

## 4. Transport & Security Hardening

Inheriting `electron/remote/server.ts` verbatim would carry real security and proxy defects. `openpi-daemon` must fix all of them:

1. **Flip default bind to loopback / Unix socket:** `electron/remote/server.ts:59` sets `DEFAULT_REMOTE_HOST = '0.0.0.0'` and line `99` falls back to `'0.0.0.0'`. `openpi-daemon` defaults to `127.0.0.1` or a `0600` Unix domain socket; Tailscale/LAN bind requires explicit opt-in config. Never recommend unencrypted HTTP on the public internet (require Tailscale or an HTTPS reverse proxy).
2. **Explicit `allowedOrigins` / trusted-proxy scheme:** `checkPostOrigin()` (`electron/remote/server.ts:272-281`) hardcodes `http://${host}`, breaking every `POST` behind HTTPS / Tailscale Serve / reverse proxies. Replace with explicit `allowedOrigins` and trusted-proxy configuration.
3. **Auth before body parsing:** `handleRequest()` (`electron/remote/server.ts:157-166`) calls `readJsonBody(request)` before `authenticate()`. Enforce `authenticate()` **before** buffering request bodies (JSON or file uploads) on every non-pairing route.
4. **Hybrid streaming transport (not all-WS):**
   - **SSE (`fetch`-streaming, `Authorization: Bearer`)** for live conversation `@earendil-works/chord/delta` patches, task graph, activity, and gates — matching `electron/remote/sse.ts:12-16` and reconnecting reliably over mobile/Tailscale networks. Replace the single active-conversation mirror (`sse.ts:109,167`) with subscriptions keyed **per explicit `conversationId`**.
   - **WebSocket** (`ws`, currently pinned under `overrides` at `package.json:107` as `8.21.1` and to be added as a direct dependency in Slice 1D) strictly for bidirectional PTY terminal I/O (`xterm.js`).
5. **No long-lived tokens in URL query strings (`ROADMAP.md:555`):** Extend `electron/remote/allowlist.ts:33` (`method: 'GET' | 'POST'`) with `PUT` for uploads (WS `Upgrade` arrives as `GET` on `server.on('upgrade', ...)`). Because browser `new WebSocket()`, `<video>`, `<audio>`, `<img>`, and PDF `<iframe>` elements cannot send `Authorization` headers, reserve **single-use short-TTL tickets** (minted via authenticated `POST`) strictly for WS `Upgrade` and `PUT /api/uploads/`; for `/api/files/` `Range` seeking, use either short-TTL `(deviceId, fileId)`-scoped reusable tickets or a narrowly scoped `HttpOnly; SameSite=Strict; Path=/api/files/` cookie (plus `Secure` over HTTPS and `Origin` check). Serve files with HTTP `Range` (`206 Partial Content`), `X-Content-Type-Options: nosniff`, and safe `Content-Disposition`.
6. **Legacy cleanup:** Rename `sendSidecar` / `SidecarCommand` in `electron/remote/sessionControl.ts:27,60` when lifting remote handlers into the daemon.

## 5. Single-Writer SQLite Ownership & Multi-Client Concurrency

- `electron/services/unifiedDb.ts:1-25` enforces **one** `NodeSqliteDatabase` serial queue per `openpi.sqlite`, `electron/pi/durable/multiHarness.ts:30` holds in-memory `tracked` state, and `electron/pi/durable/multiHarnessSetup.ts:88,95` holds in-memory `permissions` and `uiGate` state. Electron desktop and a standalone `openpi-daemon` must **never** open the same `openpi.sqlite` concurrently.
- **Attach protocol:** Use a single-daemon lockfile + Unix domain socket (PID/liveness probe). If a local daemon already holds the DB, Electron attaches to it; it never falls back to opening SQLite directly.
- **Concurrency semantics:** First-resolver-wins on UI gates (`409`/`410` for the loser, matching `electron/remote/handlers.ts:9`). Require client-supplied `requestId` for idempotent `prompt` / `steer` / `follow_up` submission (`electron/pi/durable/multiHarness.ts:142,147`, `electron/remote/sessionControl.ts:57-59`).

## 6. Headless `CredentialCipher` & `safeStorage` Migration

- Migrate `electron/session/durableMcpOAuth.ts:1` off direct `safeStorage` import onto `CredentialCipher` (`electron/services/credentials/credentialStore.ts:22-26`), shared across `SafeStorageCredentialStore`, `McpOAuthStore`, and `WebSearchStore`.
- **Versioned ciphertext envelope:** Prefix stored blobs so decryption distinguishes legacy Electron `safeStorage` blobs from headless envelopes (`aes-256-gcm:<keyId>:<iv>:<tag>:<ct>`, binding prefix and `keyId` as AES-256-GCM AAD), enabling atomic per-row key rotation.
- **Fail-closed headless cipher:** On Linux VPS / headless Mac mini, prefer `OPENPI_KEY_FILE` (rejecting any file where `mode & 0o077 !== 0`) or systemd `LoadCredential=`. If `OPENPI_MASTER_KEY` is accepted as an env var, delete it from `process.env` immediately after startup read and scrub `OPENPI_*` plus `CREDENTIALS_DIRECTORY` on interactive PTY spawns (`scrubPtyEnv()` in `electron/services/ptyShellIntegration.ts:103`). Refuse plaintext fallback.
- **Slice 1C desktop migration:** Electron decrypts existing `safeStorage` blobs once and either (a) re-encrypts them under the daemon's keyfile, or (b) keeps the 32-byte master key in OS Keychain and passes it over a private pipe/fd to the Electron-spawned child daemon (zero keyfile on disk for desktop installs).

## 7. Tool Budget & Bash-First Governance Rule

Inspired by upstream `apps/p4` and minimal-harness evidence (reinforced by `#444`):

1. **Bash-first (0 new tool):** Media, video, PDF, CSV, and CLI transforms (`ffmpeg`, `ffprobe`, `pdftotext`, `jq`, `python`) receive a file path and compose host tools via `bash`, using `read` to inspect image frames. Zero bundled `ffmpeg` and zero custom `extract_video_frames` / `pdf_parse` tools.
2. **Direct always-on (strict budget):** Only high-frequency primitives or privileged UI/network boundaries (`read`, `write`, `edit`, `bash`, `ask_question`, `web_fetch`, `web_search` when a BYOK search provider is configured, `subagent`, `tool_search`, `codemode`). `edit`/`write` remain mandatory to preserve pre-apply hunk review, `Last turn changes`, and Orchestrator plan-mode read-only boundaries (`PLAN_MODE_HIDDEN_TOOLS`).
3. **`deferred: true` + filtered `tool_search`:** Occasional or multi-step surfaces (`openpi.browser`, `openpi.orchestrator`, `subagent_spawn`/`message`/`stop`/`list`, MCP servers). Always respect `AgentDoc.modelTools`, `OrchestratorDoc`, and `-builtin:tool-search`.
4. **`callers: ['model']`:** Tools whose approval or argument invariants must never be bypassed by QuickJS `codemode` scripts (`ask_question`, `web_fetch`/`web_search`, `enter_plan_mode`/`exit_plan_mode`, `tool_search`).

## 8. Phased Vertical-Slice Roadmap

**Stage 1 — `openpi-daemon` extraction:**
- **Slice 1A — Headless Primitives & Confinement (shipped, `#448`):** Inject `HostConfig` (`dataDir`, `version`, `isPackaged`); migrate `durableMcpOAuth.ts` to `CredentialCipher`; add versioned AES-256-GCM cipher + `0600` check + rotation tests; add `daemon/` zero-electron confinement gate.
- **Slice 1B — Standalone `openpi-daemon` Server (shipped, `#450`):** CLI entrypoint; single-daemon lockfile + Unix-socket attach; hardened loopback-default HTTP server; `allowedOrigins` / trusted-proxy CSRF check; auth-before-body; per-`conversationId` SSE; retire `sendSidecar` naming.
- **Headless Lifecycle API & Multi-Session PWA (shipped, `#454`, Issue `#455`):** Default `../pwa` shell serving; host-local CLI subcommands (`key init`, `auth set-key|import|list`, `workspace add`, repeatable `--workspace`); POSIX `SIGUSR2` runtime pairing; `GET /api/workspaces|models|providers`, rate-limited `POST /api/conversations`, `POST /api/conversations/:id/model`; multi-session PWA (`<NewSessionForm />`, `<ModelSwitcher />`, reactive `/api/conversations/:id/events` switching, honest `browserAvailable: false` badge) while keeping desktop E2E parity; Mac mini / Linux VPS Tailscale Serve runbook (`docs/guides/openpi-daemon.md`).
- **Slice 1C — `OpenPiTransport` & Thin Electron Shell (foundation `#452`, thin-shell attach Issue `#465`):** Desktop `daemon.lock` single-writer ownership and `browserAvailable` capability shipped in `#452`. Issue `#465` adds Electron thin-shell attach mode (`--attach <url|unix://path>`, `OPENPI_DAEMON_URL`, `OPENPI_DAEMON_SOCKET`, dedicated `attach.js` preload exposing only `window.openpiAttach`, strict loopback Unix-socket proxy), daemon `--local-attach-token` (`0600`, `O_NOFOLLOW`, unlinked on device revocation), and fail-closed `--migrate-credentials-to-key-file` migration across all three encrypted SQLite tables (`provider_credentials`, `mcp_oauth_state`, `web_search_credentials`) while preserving embedded Electron as the default. **Phase 9.4 Live VPS verification** remains open.
- **Slice 1D — Full Multi-Device Web UI + PTY WS + Authenticated File/Upload Routes (shipped, `#458`, `#460`, `#462`, `#464`):** Startup-manifest `daemon/webUi.ts` serving `out/renderer/` (`--ui renderer` default, `connect-src 'self';`), zero-DOM `DaemonClient` + `WebOpenPiAdapter` + pairing/workspace picker (`#460`), Files/Search/Git/Agent Review RPCs + cookie-authenticated `/api/files/` (`#462`), and same-origin `WS /api/pty/ws?ticket=...` + single-use `POST /api/uploads/ticket` / `PUT /api/uploads/:ticket` uploads with `RemoteAuth.onRevoke` cleanup (`#464`).

**Stage 2 — High-ROI `apps/p4` modules built once on `openpi-daemon`:**
1. Universal `files` uploads (`<uploads>/<session>/<rand>-<name>` + `allowedReadRoots` + `<video>`/`<audio>`/PDF HTTP Range preview + bash-first `ffmpeg`/`pdftotext` guidance).
2. `search` + `context` (SQLite FTS across sessions + agent `search`/`read` pre-compaction history + `handoff`).
3. `subagents` v2 (`context: "fork"`, structured `schema` reply, `once: true`, codemode namespace option).
4. Optional `model-tools` (`generate_images` via existing `@earendil-works/pi-ai` APIs) and incremental `backup`.

## 9. Falsification & Acceptance Gates

- **Slice 1A:** Zero `'electron'` imports in `daemon/`; group/world-readable `OPENPI_KEY_FILE` is rejected; encrypted credential rows round-trip and rotate atomically with zero plaintext fallback.
- **Slice 1B:** Daemon refuses non-loopback bind without explicit opt-in; rejects unauthenticated `POST`/`PUT` bodies before buffering; accepts configured HTTPS `Origin`; rejects a second daemon targeting the same `openpi.sqlite`.
- **Slice 1C:** Desktop Electron connects to a local or VPS daemon via `DaemonClient` with zero regressions across existing Playwright E2E gates; remote VPS mode explicitly reports `openpi.browser` unavailable; legacy `safeStorage` credentials migrate cleanly.
- **Slice 1D:** Zero long-lived bearer tokens appear in any URL query string (WS PTY upgrade and `/api/files/` media requests verified); `<video>` seeking returns `206 Partial Content`; `PUT /api/uploads/` enforces auth-before-body and single-use tokens.
