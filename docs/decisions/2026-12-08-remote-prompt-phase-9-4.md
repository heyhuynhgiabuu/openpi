# Phase 9.4 — Remote Prompt, Steer, Follow-up, and Abort Controls

- **Date:** 2026-12-08
- **Status:** Accepted (owner-authorized implementation)
- **Builds on:** `2026-09-16-remote-monitoring-p0-design.md`, `2026-10-27-durable-runtime-remote-surfaces.md`
- **Tracking issue:** [#105](https://github.com/heyhuynhgiabuu/openpi/issues/105)

## 1. Host Feed Evaluation (`Conversation.watch()` & `pi-server`/`pi-client`)

Per `AGENTS.md` and `ROADMAP.md` Phase 9.1, we evaluated first-party `@earendil-works/pi-server` / `pi-client` against OpenPi's existing HTTP + SSE remote host (`electron/remote/`):

- **Native `Conversation.watch()` is already live in the feed.** Since the Pi 1.8.0 durable runtime upgrade and default cutover (`#97`, `#102`), `electron/pi/durable/liveProjection.ts` consumes `Conversation.watch()` directly and emits validated `SessionEvent`s through Electron main → `RemoteHost.dispatchSessionEvent()` → `SseHub` (`/api/events`). Both durable and legacy SDK sessions feed the same one-way SSE stream.
- **Why OpenPi keeps `RemoteHost` HTTP + SSE instead of adopting `pi-server`/`pi-client` now:** `pi-server` / `pi-client` speak framed CBOR over a separate experimental transport and do not provide OpenPi's SQLite device pairing & immediate revocation store (`RemoteDeviceStore`), same-origin CSRF checks, or desktop-bridged pre-apply review gate registry (`GateRegistry`). Keeping `RemoteHost` preserves a single audited trust boundary in Electron main with zero token-in-URL exposure.

## 2. Phase 9.4 Security Contract

Exposing `prompt`, `steer`, `follow-up`, and `abort` from paired mobile devices is gated by five binding invariants:

1. **Separate fail-closed opt-in (`controlEnabled`):** Enabling Remote monitoring/approvals does **not** enable remote prompting. Remote control starts `false` on every app launch, resets to `false` whenever Remote is disabled, and can only be toggled from desktop **Settings → General → Remote** (`IPC.REMOTE_SET_CONTROL_ENABLED`). While off, all four control routes return `403 { error: "remote_control_disabled" }`.
2. **Strict allowlist:** Only five bearer-authenticated routes are added (`GET /api/capabilities`, `POST /api/session/prompt`, `POST /api/session/steer`, `POST /api/session/follow-up`, `POST /api/session/abort`). All other mutation surfaces (`/api/pty/write`, `/api/git/*`, `/api/files/write`, `/api/settings`, `/api/extensions/enable`) remain denied by omission (`501 not_in_allowlist`).
3. **Origin + body + bearer enforcement:** Every `POST` passes `checkPostOrigin`, `MAX_BODY_BYTES`, strict Zod validation (`text` trimmed `1..16,000` chars; abort `{}`), and `RemoteAuth.verify` bearer token check.
4. **Active session required (`409 no_active_session`):** Remote clients may only interact with the already-active desktop session; they cannot open arbitrary workspaces or spawn new sessions.
5. **Desktop policy parity & sanitized audit:** Commands dispatch through Electron main's `sendSidecar` (`prompt`, `steer`, `follow_up`, `abort`) — every resulting tool call passes through the exact same workspace trust, protected-path, high-risk confirmation, and `beforeTool` pre-apply review gates as desktop. Main emits an audit line (`[openpi:remote] <action> from device #<id>`) without logging prompt text or tokens.
