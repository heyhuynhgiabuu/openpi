# Changelog

## [0.13.0] - 2026-12-24

- Post-`v0.12.0` feature and hardening release: persisted sandboxed HTML artifacts (`coca.artifact`), subagents v2 (`context: 'fork'` and structured schema output), SQLite FTS5 session search & context recall (`coca.search`), universal per-conversation file attachments, opt-in macOS Seatbelt `strictHomeReads`, `v0.12.1` security hardening, typed policy-prefs RPC with Web-mode stub gating, and an expanded real-Chromium E2E CI gate.

### Added

- **Persisted sandboxed artifacts (`coca.artifact`)** — durable conversation-scoped interactive HTML artifacts (`docs/decisions/2026-12-24-sandboxed-artifacts.md`) served under opaque-origin `sandbox="allow-scripts"` with `connect-src 'none'`, nonce-bound state persistence across reloads, replay-unsafe publish guard, DAG byte cap, subagent exclusion, and read-only Orchestrator plan-mode blocking ([`#518`](https://github.com/heyhuynhgiabuu/openpi/pull/518)).
- **Subagents v2** — `context: 'fork'` parent-lineage isolation with Orchestrator fork guard and structured JSON Schema output validation (ReDoS/keyword/node/size caps, banning `uniqueItems`) ([`#519`](https://github.com/heyhuynhgiabuu/openpi/pull/519)).
- **SQLite FTS5 session search & context recall (`coca.search`)** — workspace-scoped `sessions.searchFts` wired into the Command Palette (`⇧⌘P`) (`docs/decisions/2026-12-24-session-fts-search.md`), `session_read` following `pi-durable` fork lineage, live-sessions join, purge FTS cleanup, and unauthorized-caller rejection ([`#521`](https://github.com/heyhuynhgiabuu/openpi/pull/521)).
- **Universal per-conversation file attachments** — streaming ticket staging with atomic `.tmp` swap, `Path=/api/files/` cookie-authenticated serving (`Content-Disposition: attachment`, `nosniff`, `sandbox; default-src 'none'`), O(N) HTML/SVG/UTF-8 sniffing with canonical MIME extension preservation, saved-attachment delete UI, send-gate dedup, and remote SSH upload rejection ([`#522`](https://github.com/heyhuynhgiabuu/openpi/pull/522)).
- **Opt-in macOS Seatbelt `strictHomeReads`** — `policy.sandbox_strict_home_reads` (`server/services/macosSandboxStrictHome.ts`, default `false`) denies sandboxed shell reads of personal folders (`Documents`, `Desktop`, `Downloads`, `Movies`, `Pictures`, `Music`, `iCloud Drive (Mobile Documents)`, `Keychains`, `Mail`, `Messages`, `Safari`, `Cookies`, `Group Containers`, browser profiles, and sensitive `~/.config` subdirs) while preserving workspace, git/worktree metadata, temp, and dev toolchains ([`#520`](https://github.com/heyhuynhgiabuu/openpi/pull/520)).
- **Typed policy-prefs RPC & expanded Chromium E2E CI gate** — added `permissions.getPolicyPreferences` and `permissions.setPolicyPreference` (strict 3-key enum calling `onPermissionsChanged()`) plus `tests/e2e/v013Surfaces.spec.ts` paired with `tests/e2e/daemonWebUi.spec.ts` and `scripts/assertDaemonWebUiE2eRan.mjs` (`expected >= 2`) ([`#524`](https://github.com/heyhuynhgiabuu/openpi/pull/524), [`#523`](https://github.com/heyhuynhgiabuu/openpi/issues/523)).

### Fixed

- **Security hardening (`v0.12.1`)** — MCP stdio OS sandboxing (blocking untrusted project `sandbox` fields, writable cache defaults, tmp/cache ownership checks), `executeBash` env scrubbing, Linux fail-closed sandbox, Cloudflare Access `sub` claim handling, and dead extensions trust hash removal ([`#517`](https://github.com/heyhuynhgiabuu/openpi/pull/517)).
- **Pre-`v0.13.0` Web UI stabilization** — exposed policy toggles in Web mode while keeping `FORBIDDEN_PREF_PREFIXES` intact on generic `prefs.*`, hardened `useBooleanPrefs` and `PermissionsPane` load/save/rollback concurrency and read-only rules drawer gating, capability-gated dead Web-mode stubs (`canCreateWorktree`, `canRunInlineShell`, `canRevealFile`), and synced `AGENTS.md` `coca.* (and legacy openpi.*)` wording ([`#524`](https://github.com/heyhuynhgiabuu/openpi/pull/524), [`#523`](https://github.com/heyhuynhgiabuu/openpi/issues/523)).

### Documentation

- Added TLS-MITM secret proxy design RFC (`docs/decisions/2026-12-24-macos-sandbox-and-secret-proxy.md`, Part B — RFC/docs-only; no MITM proxy code shipped) ([`#520`](https://github.com/heyhuynhgiabuu/openpi/pull/520)).

### Known Limitations

- Inline shell mode (`⌘⇧X`) and Git worktree session creation are desktop-only and hidden/unintercepted in Web mode; use the interactive Terminal PTY (`⌘J` / `⇧⌘T`) instead.
- Remote SSH workspaces do not support universal file attachment uploads.
- TLS-MITM secret proxy (`policy.sandbox_secret_proxy`) is currently an unimplemented design RFC.

## [0.12.0] - 2026-12-23

- First Zero-Electron **Coca** release: standalone Node headless daemon (`daemon/` + `server/`) serving the full SolidJS web workbench (`src/`), unified `coca` CLI + OS service manager (`launchd` / `systemd`), `~/.coca` default data directory with non-destructive `coca migrate`, Cloudflare Tunnel + Access JWT verification, SVG/PNG PWA icons, and pre-release stabilization.

### Added

- **Standalone headless daemon & full Web UI** — startup-manifest static HTTP server (`daemon/webUi.ts`) with async Brotli/Gzip compression, multi-client SSE fan-out, allowlisted RPC, Files/Search/Git/Agent Review endpoints, cookie-authenticated `/api/files/` & Web session export (`GET /api/files/export/:id`), interactive PTY WebSocket (`WS /api/pty/ws`), streaming ticket image uploads (`POST /api/uploads/ticket` + `PUT /api/uploads/:ticket`), core resources/side question/MCP CRUD & provider/MCP OAuth with manual redirect paste, SSH remote targets RPC, and sandboxed HTML preview ([`#448`](https://github.com/heyhuynhgiabuu/openpi/pull/448), [`#450`](https://github.com/heyhuynhgiabuu/openpi/pull/450), [`#452`](https://github.com/heyhuynhgiabuu/openpi/pull/452), [`#454`](https://github.com/heyhuynhgiabuu/openpi/pull/454), [`#458`](https://github.com/heyhuynhgiabuu/openpi/pull/458), [`#460`](https://github.com/heyhuynhgiabuu/openpi/pull/460), [`#462`](https://github.com/heyhuynhgiabuu/openpi/pull/462), [`#464`](https://github.com/heyhuynhgiabuu/openpi/pull/464), [`#492`](https://github.com/heyhuynhgiabuu/openpi/pull/492), [`#494`](https://github.com/heyhuynhgiabuu/openpi/pull/494), [`#497`](https://github.com/heyhuynhgiabuu/openpi/pull/497); RFC [`#446`](https://github.com/heyhuynhgiabuu/openpi/pull/446); legacy `pwa/` UI from [`#456`](https://github.com/heyhuynhgiabuu/openpi/pull/456) and Electron attach files from [`#466`](https://github.com/heyhuynhgiabuu/openpi/pull/466) removed in [`#500`](https://github.com/heyhuynhgiabuu/openpi/pull/500)).
- **`coca` CLI, OS service manager, backup/restore & migration** — unified `coca` CLI (with `openpi` compat alias), local Unix control socket, `daemon.json` config, QR pairing, `launchd`/`systemd` service manager with preflight checks and `uninstall --legacy`, stopped-daemon `backup`/`restore`, non-destructive `coca migrate` (`~/.openpi-daemon` → `~/.coca`) keeping legacy roots hard-protected in policy and OS sandboxes, and `COCA_*` / `OPENPI_*` dual env scrubbing & secret erasure ([`#470`](https://github.com/heyhuynhgiabuu/openpi/pull/470), [`#472`](https://github.com/heyhuynhgiabuu/openpi/pull/472), [`#474`](https://github.com/heyhuynhgiabuu/openpi/pull/474), [`#504`](https://github.com/heyhuynhgiabuu/openpi/pull/504)).
- **Cloudflare Access hardening & Coca branding** — fail-closed RS256 `Cf-Access-Jwt-Assertion` verification on HTTP and WS upgrades, `devices` RPC, `crossorigin="use-credentials"` Web App Manifest, pixel `C` `CocaLogo`, SVG favicon + opaque RGB PNG icons (`apple-touch-icon.png`, `icon-192.png`, `icon-512.png`), synced `manifest-src 'self'` CSP, and `coca-*` release archives across macOS/Linux/Windows ([`#498`](https://github.com/heyhuynhgiabuu/openpi/pull/498), [`#506`](https://github.com/heyhuynhgiabuu/openpi/pull/506), [`#508`](https://github.com/heyhuynhgiabuu/openpi/pull/508)).

### Changed

- **Zero-Electron architecture & cleanup** — removed 100% of Electron dependencies, legacy `pwa/` shell, embedded `openpi.browser` (`WebContentsView`), dead `SingleDurableHarness`, unreachable code, and dead CSS; consolidated duplicated helpers; moved `electron/` → `server/` with zero-`electron*` confinement checks and Chromium `daemonWebUi.spec.ts` E2E CI gate ([`#480`](https://github.com/heyhuynhgiabuu/openpi/pull/480), [`#482`](https://github.com/heyhuynhgiabuu/openpi/pull/482), [`#484`](https://github.com/heyhuynhgiabuu/openpi/pull/484), [`#486`](https://github.com/heyhuynhgiabuu/openpi/pull/486), [`#490`](https://github.com/heyhuynhgiabuu/openpi/pull/490), [`#500`](https://github.com/heyhuynhgiabuu/openpi/pull/500), [`#502`](https://github.com/heyhuynhgiabuu/openpi/pull/502)).
- **Daemon performance & mobile responsive UI** — dropped idle SSE timers, added stateless metrics and log rotation, and polished mobile responsive layout, safe-area insets, and touch overlays ([`#468`](https://github.com/heyhuynhgiabuu/openpi/pull/468), [`#476`](https://github.com/heyhuynhgiabuu/openpi/pull/476), [`#478`](https://github.com/heyhuynhgiabuu/openpi/pull/478)).

### Fixed

- **Browser `fetch` receiver (`Illegal invocation`)** — wrapped default `globalThis.fetch` in `daemonClient.ts` and `sseStream.ts` and destructured `fetchFn` in `daemonTickets.ts`, fixing Terminal PTY ticket creation and image uploads in real browsers ([`#508`](https://github.com/heyhuynhgiabuu/openpi/pull/508)).
- **macOS `launchctl` reload race & release polish** — polled `launchctl list` until `bootout` completes before `bootstrap`, retried transient `bootstrap` failures, failed closed if the agent stays unloaded, updated `extract-release-notes.mjs`/`release.mjs`/`Welcome.tsx`/`cloudflare-access.md`, and padded `.welcome-logo-stage` ([`#508`](https://github.com/heyhuynhgiabuu/openpi/pull/508)).
- **Startup resource release & image/tool_search wiring** — released resources on `openMultiDurableHarness` failure and wired image processor, filtered `tool_search`, and deferred background subagents ([`#444`](https://github.com/heyhuynhgiabuu/openpi/pull/444), [`#488`](https://github.com/heyhuynhgiabuu/openpi/pull/488)).

### Known Limitations

- Inline shell mode (`⌘⇧X` in the composer) is not yet available in Web mode; use the interactive Terminal PTY (`⌘J` / `⇧⌘T`) instead.

## [0.11.1] - 2026-12-20

- Post-`v0.11.0` stabilization, Mobile PWA `ask_question` bridge, `ResizeHandle` ARIA bounds aligned with CSS layout caps, real Electron Playwright E2E CI gate for Mobile PWA + Git/Review + `ResizeHandle`, and fail-closed loopback bind & dual-SSE revocation race fixes.

### Added

- **Mobile PWA `ask_question` bridge** — structured remote question answers (`ask_question` gates bridged as `kind: 'input'` with fail-closed validation, keyed SolidJS 2.0.5 `<For>` preserving focus/IME across `gate_update`, `controlEnabled` gate on free-text `Other` input, and `deviceId`-tagged audit logs) ([`#436`](https://github.com/heyhuynhgiabuu/openpi/pull/436)).
- **`ResizeHandle` ARIA bounds & CSS-cap alignment** — exposed rounded finite `aria-valuenow`/`aria-valuemin`/`aria-valuemax` and distinct labels on both splitters (`Sidebar` `200..400`, `ConversationPreviewSplit` matched to `.main-panel-preview` `min(820px, 64vw, calc(100% - 360px))` and `min(320px, 100%)` via `computePreviewMaxWidth` + `usePreviewContainerBounds`), extracted `usePreviewTabState` (keeping `ConversationPreviewSplit.tsx` under 300 LOC), and fixed rail-floor/ceiling resizing with finite guards ([`#438`](https://github.com/heyhuynhgiabuu/openpi/pull/438)).
- **Real Electron E2E gate for Mobile PWA, Git/Review & `ResizeHandle` ARIA** — added CI-pinned `tests/e2e/remotePwaAndGitReview.spec.ts` + witness checker (`scripts/assertRemotePwaGitE2eRan.mjs`) covering pairing, live SSE `ask_question`, `controlEnabled=false` HTTP `403` guard, remote prompt, revocation across reload, Since-Last-Seen `Updated` re-appearance on same-line-count edits, explicit-path commit, and live `ResizeObserver` ARIA updates ([`#440`](https://github.com/heyhuynhgiabuu/openpi/pull/440)).

### Fixed

- **v0.11 stabilization** — added `--no-color` to `getGitCommitDiff` and the conflict numstat query (completing `--no-color` coverage across Git diff/numstat/log/branch readers), unified `detectPatchFileLifecycle`, reconciled unresolved conflict counts, rejected combined conflict patches in `splitRawPatch`, fixed `isThemeApplied()` / `--shiki-*` inline mirroring, removed dead `gitCommitMessage` rules + 24 unused vars, added Windows `itWithGitTimeout`, and wired keyboard resizing on `ResizeHandle` ([`#434`](https://github.com/heyhuynhgiabuu/openpi/pull/434)).
- **Mobile PWA dual-SSE revocation race & fail-closed loopback bind** — forwarded `unauthorized` frames from `pwa/LiveView.tsx` to `handleRevoked()` so a 401 on the `LiveView` stream no longer clears the token silently before `App` redirects to `Pair`, and added prototype-safe `resolveRemoteBind()` normalizing `127.0.0.1`/`localhost`/`::1`/`[::1]` while throwing on unrecognized `OPENPI_REMOTE_HOST` values instead of falling back to all interfaces ([`#440`](https://github.com/heyhuynhgiabuu/openpi/pull/440)).

## [0.11.0] - 2026-12-20

- First-party `openpi.web` durable extension (`web_fetch` + opt-in BYOK `web_search` with real Linux `dbus`/`gnome-keyring` E2E CI gate), Settings UI design-system polish & provider OAuth browser linking (including Anthropic `OpenPi/<version>` User-Agent fix), conversation tool group worklog & tool row redesign, and output contrast, theme-derived luminous text shimmer, and docked confirm permission gate above the composer.

### Added

- **First-party `openpi.web` durable extension (`web_fetch` + opt-in BYOK `web_search`)** — zero-config SSRF-pinned `web_fetch` (HTML-to-Markdown cleanup + host rules in **Settings → Permissions**) and opt-in BYOK `web_search` (Brave, Tavily, Exa, SearXNG encrypted with Electron 45 async `safeStorage`, DNS pinning, redirect refusal, and egress sandbox enforcement), gated in CI by `tests/e2e/webTools.spec.ts` + witness under real Linux `dbus`/`gnome-keyring` ([`#425`](https://github.com/heyhuynhgiabuu/openpi/pull/425)).
- **Docked `<ConfirmGateDock>` above the composer & overflow review cue** — strictly disjoint 3-way partition routing active-conversation `confirm` gates directly above `<Composer>` (matching `AskQuestionDock`, with `role="alertdialog"` without `aria-modal`, `+N more` queue badge, keyed transitions, and `Escape` no-op that never silently denies), automatic handoff back to the centered modal on Homescreen/Welcome or expanded side panel (`sidePanelExpanded`), narrowed `OPEN_DIALOG_SELECTOR`, and shared `ConfirmGateMessage` raising preview height caps with a flex-pinned overflow review button (`"More content below — jump to bottom"`) that retains keyboard focus on `<pre>` ([`#431`](https://github.com/heyhuynhgiabuu/openpi/pull/431)).

### Changed

- **Conversation tool group worklog & tool rows redesign** — single-level `TurnWorklog` summaries capped at 2 priority clauses + duration + separate failed pill, dedicated `SearchToolRow` / `WebToolRow` / `ToolCopyButton` components, redacted URL helpers, and expandable partial streaming output ([`#429`](https://github.com/heyhuynhgiabuu/openpi/pull/429)).
- **Output contrast, typography hierarchy & luminous text shimmer** — calibrated dark and strong-contrast neutral tokens across `tokens.css` and `appearancePalette.ts`; replaced dead `.md-code-inline` / `.md-link` selectors with live `code:not(pre > code, :where(.md-pill code))` and `a:not(.md-pill)` (keeping muted parity in `.thinking-body` and `.subagent-parent-prompt-body` and excluding nested `<code>` inside `.md-pill`); removed dark-only inline `ToolShimmerPane` overrides in favor of theme-derived leaf-only specular sweeps gated on `prefers-reduced-motion: no-preference` + `forced-colors: none` with `CanvasText` fallback; suppressed duplicate `LiveActivityRow` while preserving polite `<output class="sr-only">` tool announcements; and simplified `ConfirmGateActions` (binary `No`/`Yes` without redundant default `Cancel`, `Allow once` rightmost) ([`#431`](https://github.com/heyhuynhgiabuu/openpi/pull/431)).
- **Settings UI design-system polish & extension discovery** — rebuilt `WebToolsSection` and `RemoteSection` on canonical `.osp-*`/`.mcp-*` components with reactive `Save`/`Clear`/pairing controls, search highlight wiring, and `tests/RemoteSection.test.tsx`; added `package.json#pi.extensions` manifest validation, root `index.{ts,js}` sibling suppression, and explicit configured file discovery in `electron/services/extensionFiles.ts` ([`#427`](https://github.com/heyhuynhgiabuu/openpi/pull/427)).

### Fixed

- **Provider OAuth browser linking & Anthropic HTTP 429** — extracted `electron/session/providerOAuthFlow.ts` to auto-open safe OAuth/device URLs externally (RFC 8252), preserve URL/instructions/device code across `prompting`/`progress`, allow blank `text` prompts, enforce single-slot `AbortSignal` cancellation, render `Open in browser` + `Cancel` controls, and send an honest `OpenPi/<version>` User-Agent on `openpi-api-net` so Anthropic's `/v1/oauth/token` endpoint stops 429ing Chromium's default `Electron/...` UA ([`#427`](https://github.com/heyhuynhgiabuu/openpi/pull/427)).
- **Centered modal `.ask-overlay` cascade bug & Windows CI hardening** — removed dead `.ask-overlay` class overriding `.extension-ui-overlay`, restored `display: flex` centering, `flex-wrap: wrap`, `overscroll-behavior: contain`, and `aria-labelledby` on `ExtensionUiDialog` and `PreapplyReview` ([`#431`](https://github.com/heyhuynhgiabuu/openpi/pull/431)); hardened Windows CI Git test teardown (`rmDirWithRetry`) and subprocess timeouts ([`#427`](https://github.com/heyhuynhgiabuu/openpi/pull/427)).

## [0.10.0] - 2026-12-19

- Phase 2B Linux `bubblewrap` filesystem sandbox & Phase 2C opt-in HTTP/CONNECT egress proxy with macOS Seatbelt network lock, opt-in `openpi.orchestrator` mode with subagent model/thinking routing & unified Model/Thinking picker, `openpi.ask` (`ask_question`) durable tool & docked Question Card, Tools & MCP server manager with HTTP OAuth & corporate proxy support, Forking v2, Terminal Selection → Composer (`⌘L`), Since-Last-Seen Review changes, redesigned Settings & expanded Appearance customizations, Electron 45 async `safeStorage` with complete removal of `@ff-labs/fff-node`, SQLite startup integrity & crash-resilience hardening, and pre-`v0.10.0` stabilization.

### Added

- **Phase 2B Linux `bubblewrap` filesystem sandbox & Phase 2C opt-in HTTP/CONNECT egress proxy + macOS Seatbelt network lock** — OS-level Linux filesystem confinement in `SandboxedExecutionEnv` via trusted-path `bwrap` with startup probe, honest `Inactive` degradation, canonical secret/socket masking, and real Ubuntu 24.04 kernel CI verification; opt-in `policy.sandbox_network_egress` toggle (enforced in all modes including `YOLO`) with authenticated loopback HTTP/CONNECT proxy, IANA IPv4/IPv6 SSRF guard & DNS pinning, corporate proxy chaining, macOS Seatbelt network lock, curated dev-registry allowlist, and `network_host` Allow/Deny rules UI ([`#416`](https://github.com/heyhuynhgiabuu/openpi/pull/416), [`#418`](https://github.com/heyhuynhgiabuu/openpi/pull/418)).
- **Opt-in `openpi.orchestrator` mode, subagent model/thinking routing & unified Model/Thinking picker** — Antigravity-aligned Orchestrator handoff (`enter_plan_mode` / `exit_plan_mode`, direct passthrough on identical slots, mid-execution user `steer` hand-back, hidden internal review markers), per-preset & default subagent model/thinking routing with failover, unified `ModelThinkingPicker` with brand-colored provider icons, and Side Question composer design-system parity ([`#400`](https://github.com/heyhuynhgiabuu/openpi/pull/400), [`#402`](https://github.com/heyhuynhgiabuu/openpi/pull/402), [`#404`](https://github.com/heyhuynhgiabuu/openpi/pull/404)).
- **First-party `openpi.ask` (`ask_question`) durable tool & docked Question Card UI** — durable `ToolPark` extension surfacing structured questions through the docked `<AskQuestionDock>` Question Card UI above the composer ([`#412`](https://github.com/heyhuynhgiabuu/openpi/pull/412)).
- **Tools & MCP server manager, desktop HTTP MCP OAuth sign-in & OS/corporate network proxy support** — global `~/.pi/agent/mcp.json` CRUD with live reload and dead Packages cleanup, OpenPi design-system rebuild of Tools & MCP manager, desktop loopback PKCE OAuth sign-in/sign-out backed by `safeStorage` SQLite storage, and OS/corporate HTTP(S) proxy support for provider, OAuth, and MCP traffic ([`#388`](https://github.com/heyhuynhgiabuu/openpi/pull/388), [`#390`](https://github.com/heyhuynhgiabuu/openpi/pull/390), [`#392`](https://github.com/heyhuynhgiabuu/openpi/pull/392), [`#394`](https://github.com/heyhuynhgiabuu/openpi/pull/394)).
- **Forking v2, Terminal Selection → Composer (`⌘L`), Since-Last-Seen Review state & High-ROI workbench UX** — parent lineage with `Forked from` banner, worktree-aware fork and TopBar leaf-fork; `⌘L` / `Ctrl+Shift+L` and `"Add to chat"` terminal selection chips; Review `New`/`Updated`/`Unreviewed`/`Mark seen` diff tracking; and `Cmd+1..9` tab switching, Settings deep-links, Markdown image cap, Browser controls, live OSC terminal titles, Reveal in Finder, and `CodePreview` C comment support ([`#396`](https://github.com/heyhuynhgiabuu/openpi/pull/396), [`#398`](https://github.com/heyhuynhgiabuu/openpi/pull/398), [`#408`](https://github.com/heyhuynhgiabuu/openpi/pull/408)).
- **Automated Electron Playwright E2E gate for Orchestrator & post-`v0.9.0` surfaces** — CI-pinned `tests/e2e/orchestratorAndSurfaces.spec.ts` covering Orchestrator handoff, Fork v2, and Side Question UI without live keys ([`#410`](https://github.com/heyhuynhgiabuu/openpi/pull/410)).

### Changed

- **Settings Screen Redesign & Expanded Appearance customizations** — Antigravity-inspired compact modal (`1080×820`, `236px` rail, 4 groups / 11 canonical tabs), pinned live Search settings with keyboard navigation and async section jump, `Conversation steps` (Default/Verbose), live Light/Dark palette editor with collapsible `Code Preview`, merged Custom Themes, collapsible `Advanced Settings` (`Conversation width`, `Context and quota indicator`, `Floating chat input`, `Reduce motion`, `Screen reader mode`), floating Overview card defaulting closed, and high-contrast `Context window` popover ([`#420`](https://github.com/heyhuynhgiabuu/openpi/pull/420)).
- **Electron 45 async `safeStorage`, quiet dev updater & complete removal of `@ff-labs/fff-node`/`ffi-rs`** — migrated credentials encryption to Electron 45 async `safeStorage`, silenced unpackaged dev `autoUpdater` noise, and replaced `@ff-labs/fff-node` / `ffi-rs` with pure async `pi-env listFiles` + `fs.promises` workspace grep ([`#406`](https://github.com/heyhuynhgiabuu/openpi/pull/406)).

### Fixed

- **Durability & crash resilience** — abort archived/deleted session tasks & zombie UI gates plus remote sandbox footer status; startup SQLite `PRAGMA quick_check(1)` with atomic quarantine & `ENOSPC`/`SQLITE_FULL` dialogs, bounded `localStorage` LRU persistence for `reviewSeenState`, `ask_question` restart-replay E2E coverage, and non-mutating missing-model fallback on resume ([`#386`](https://github.com/heyhuynhgiabuu/openpi/pull/386), [`#414`](https://github.com/heyhuynhgiabuu/openpi/pull/414)).
- **Pre-`v0.10.0` stabilization** — preserved main composer `/name ` slash prefill on selection, added floating Overview explicit `×` close button & card-scoped `Escape` dismiss, passed `queueMode` into `FloatingChatInput` and cleared stale `justSentPrompt` on `agent_end` / rejected prompt, installed `bubblewrap` on Ubuntu in `.github/workflows/release.yml` for Linux sandbox kernel tests, and hardened E2E/unit test coverage ([`#422`](https://github.com/heyhuynhgiabuu/openpi/pull/422)).

## [0.9.0] - 2026-12-17

- Lockstep `@earendil-works/*@1.10.0` upgrade with durable `parkAtGate` approvals surviving restart, Permission Modes Phase 1 (`Strict` / `Scoped` / `YOLO`) & Phase 2A macOS Seatbelt filesystem sandbox (`SandboxedExecutionEnv`), Antigravity-aligned Subagents UX & `StepsCard`, editable/withdrawable queued messages, permanent `AppRail` & `TopBarSessionTabs`, real Playwright E2E CI gate, and 0 production files over 300 LOC.

### Added

- **Permission Modes Phase 1 (`Strict` / `Scoped` / `YOLO`) & Phase 2A (`SandboxedExecutionEnv` on macOS)** — SQLite-backed `permission_rules`, locked hard secret/`.git`/`userData` invariants, Composer `<PermissionPicker />`, Settings → General → Permissions rules drawer, and OS-level macOS Seatbelt filesystem sandbox (`sandbox-exec`) wrapping local agent `ExecutionEnv.exec` via `argv` with fail-closed startup probe, APFS case-insensitive regex & `file-link`/`file-clone` denies, worktree `.git`/`commondir` read-only handling, and honest UI status ([`#356`](https://github.com/heyhuynhgiabuu/openpi/pull/356), [`#380`](https://github.com/heyhuynhgiabuu/openpi/pull/380)).
- **Antigravity-aligned Subagents UX, streaming worklog & `StepsCard`** — subagent inspector/tabs, durable foreground persistence, direct background messaging, inline blocked banner & inspector gate card, `Needs attention` rail, streaming worklog with Created/Edited Open Diff pills, and pure-renderer `StepsCard` checklist ([`#368`](https://github.com/heyhuynhgiabuu/openpi/pull/368), [`#370`](https://github.com/heyhuynhgiabuu/openpi/pull/370), [`#372`](https://github.com/heyhuynhgiabuu/openpi/pull/372), [`#374`](https://github.com/heyhuynhgiabuu/openpi/pull/374)).
- **Editable & withdrawable queued messages** — withdraw queued steer/follow-up messages back to the composer or delete them mid-run via `Submission.abort` IPC without aborting the turn ([`#378`](https://github.com/heyhuynhgiabuu/openpi/pull/378)).
- **Shell navigation & diagnostics** — permanent `AppRail`, primary `TopBarSessionTabs` with pinned `Home`, `SessionSubHeader` context bar, Overview TODO panel, and copyable diagnostics report ([`#345`](https://github.com/heyhuynhgiabuu/openpi/pull/345), [`#349`](https://github.com/heyhuynhgiabuu/openpi/pull/349), [`#350`](https://github.com/heyhuynhgiabuu/openpi/pull/350), [`#351`](https://github.com/heyhuynhgiabuu/openpi/pull/351), [`#352`](https://github.com/heyhuynhgiabuu/openpi/pull/352)).
- **Real Playwright E2E CI gate & efficiency/bash guards** — automated Linux Playwright E2E gate (`permissionsAndRestart.spec.ts` + witness), lifetime efficiency stats with subagent rollup, fail-fast `serverLike` bash guard with 300s default timeout, and `MEMORY.md` heading-index prompt diet ([`#360`](https://github.com/heyhuynhgiabuu/openpi/pull/360), [`#362`](https://github.com/heyhuynhgiabuu/openpi/pull/362)).

### Changed

- **Lockstep `@earendil-works/*@1.10.0` upgrade & durable runtime hardening** — upgraded `pi-durable`, `pi-ai`, `pi-env`, `pi-codemode`, `pi-mcp`, `pi-schema`, and `chord` to `1.10.0`, replaced Photon with `pi-images` (`createNodePiImages` + `createFitImagesExtension`), added per-server MCP namespaces with `pending: true` non-blocking startup, migrated workspace file search to `pi-env` `openFileSearch`, switched system prompts to skill-index-only, and replaced volatile gates with durable `parkAtGate` signals + background subagent `SubmissionSettled` parent wakeup ([`#354`](https://github.com/heyhuynhgiabuu/openpi/pull/354)).
- **Lazy `fffHost` & 300-LOC modularization completion** — lazy-initialized `@ff-labs/fff-node` only on `FFF_GREP` (eliminating duplicate workspace FS watchers) and decomposed all remaining production files in `electron/` + `src/` to `<= 300 LOC` ([`#364`](https://github.com/heyhuynhgiabuu/openpi/pull/364), [`#382`](https://github.com/heyhuynhgiabuu/openpi/pull/382)).

### Fixed

- **Security hardening across browser, MCP, bash/PTY, diffs & subagents** — bounded oversize diffs, remote symlink & tool path normalization, hardened browser navigation & MCP isolation, workspace trust manifest, local bash/PTY env scrubbing, subagent attribution & out-of-band compartmentalization, and safe `codemode` sibling `preapply_review` wakeup ([`#343`](https://github.com/heyhuynhgiabuu/openpi/pull/343), [`#358`](https://github.com/heyhuynhgiabuu/openpi/pull/358), [`#360`](https://github.com/heyhuynhgiabuu/openpi/pull/360)).
- **Restart-gate orphan recovery, Review tab reactivity & UI polish** — recovered rehydrated background gates on restart, fixed `ReviewPane` 3s git polling refresh/flicker loop, centered `ConfirmDialog` with dark-mode danger contrast, unified SSH modal surface/contrast, and fixed `durable://` remote API snapshots ([`#342`](https://github.com/heyhuynhgiabuu/openpi/pull/342), [`#354`](https://github.com/heyhuynhgiabuu/openpi/pull/354), [`#362`](https://github.com/heyhuynhgiabuu/openpi/pull/362), [`#366`](https://github.com/heyhuynhgiabuu/openpi/pull/366), [`#376`](https://github.com/heyhuynhgiabuu/openpi/pull/376)).

## [0.8.0] - 2026-12-14

- Agentic Development Environment (ADE) workbench overhaul: persistent sessions sidebar with local notifications and View/Archive controls, sandboxed in-app Browser tab with agent automation (`openpi.browser`), element picker, console errors, screenshots, and localhost link routing, end-to-end composer image attachments, OAuth bundling/re-auth fixes, and redesigned SSH Remote Workspaces + streamlined Welcome screen.

### Added

- **In-app Browser tab & agent browser control (`openpi.browser`)** — sandboxed Electron `WebContentsView` tab with Overview entry and globe icon, CDP-allowlisted agent tools (`navigate_page`, `take_snapshot`, `click`, `fill`, `press_key`, `take_screenshot`, `list_console_messages`, `wait_for`) usable directly or via Codemode, per-host external navigation approval gates, active-control badge with Stop/takeover, and `chrome-devtools-mcp` recipe with mandatory `evaluate_script` approval ([`#304`](https://github.com/heyhuynhgiabuu/openpi/pull/304), [`#327`](https://github.com/heyhuynhgiabuu/openpi/pull/327), [`#328`](https://github.com/heyhuynhgiabuu/openpi/pull/328), [`#329`](https://github.com/heyhuynhgiabuu/openpi/pull/329), [`#330`](https://github.com/heyhuynhgiabuu/openpi/pull/330)).
- **Browser-to-chat workflow & localhost link routing** — inspect/pick DOM elements into composer context, right-click "Add selection to chat" / "Pick element for chat…" / "Inspect", attach console errors from the toolbar badge, capture viewport screenshots with the toolbar camera button, and open `localhost` / loopback links clicked in chat directly in the in-app Browser tab ([`#324`](https://github.com/heyhuynhgiabuu/openpi/pull/324), [`#333`](https://github.com/heyhuynhgiabuu/openpi/pull/333), [`#337`](https://github.com/heyhuynhgiabuu/openpi/pull/337), [`#339`](https://github.com/heyhuynhgiabuu/openpi/pull/339)).
- **End-to-end image prompt attachments** — extended `prompt`, `steer`, and `followUp` across renderer, preload, main IPC, and `pi-durable` with automatic model vision checks, image resizing, transcript rendering, and composer clipboard paste / drag-and-drop thumbnail chips ([`#335`](https://github.com/heyhuynhgiabuu/openpi/pull/335), [`#336`](https://github.com/heyhuynhgiabuu/openpi/pull/336)).
- **Persistent sessions sidebar, activity tracking & local Inbox** — always-available sessions sidebar with live activity dots and Needs attention section, persisted local Notifications popover (`All` / `Unread`), background `needs_input` routing for review/policy prompts, View menu (`Group by`, `Sort by`, `Mark all done`, and recoverable Archived sessions), and checklist-card TODO tray ([`#307`](https://github.com/heyhuynhgiabuu/openpi/pull/307), [`#310`](https://github.com/heyhuynhgiabuu/openpi/pull/310), [`#311`](https://github.com/heyhuynhgiabuu/openpi/pull/311), [`#314`](https://github.com/heyhuynhgiabuu/openpi/pull/314), [`#315`](https://github.com/heyhuynhgiabuu/openpi/pull/315), [`#318`](https://github.com/heyhuynhgiabuu/openpi/pull/318), [`#320`](https://github.com/heyhuynhgiabuu/openpi/pull/320), [`#322`](https://github.com/heyhuynhgiabuu/openpi/pull/322), [`#323`](https://github.com/heyhuynhgiabuu/openpi/pull/323)).
- **ADE File Reader, conversation worklog, unified right surface, worktrees & `/btw` Side Question** — preview-first Shiki/Markdown file reader with hover line comments and lazy CodeMirror 6 editing, sandboxed HTML preview with strict CSP, collapsible `TurnWorklog` with sticky `TurnDiffPill` and inline markdown pills, unified right surface (`Overview`, `+` launcher, `SubagentInspectorTab`, collapsible context rails), hardened SQLite-backed Git worktrees (`openpi/<shortId>`), and `/btw` zero-tool Side Question tabs ([`#174`](https://github.com/heyhuynhgiabuu/openpi/pull/174), [`#176`](https://github.com/heyhuynhgiabuu/openpi/pull/176), [`#178`](https://github.com/heyhuynhgiabuu/openpi/pull/178), [`#180`](https://github.com/heyhuynhgiabuu/openpi/pull/180), [`#182`](https://github.com/heyhuynhgiabuu/openpi/pull/182), [`#200`](https://github.com/heyhuynhgiabuu/openpi/pull/200), [`#204`](https://github.com/heyhuynhgiabuu/openpi/pull/204), [`#206`](https://github.com/heyhuynhgiabuu/openpi/pull/206)).

### Changed

- **Redesigned SSH Remote Workspaces UI & streamlined Welcome screen** — rebuilt `SshWorkspaceModal` on the opaque themed modal shell with numbered Verify / Test / Open steps, two-step delete confirmation, Escape/backdrop dismissal, Homescreen `SSH…` chip, and direct Welcome `Connect via SSH` entry; removed the stale Welcome onboarding wall and dead `GET_FIRST_RUN` IPC ([`#340`](https://github.com/heyhuynhgiabuu/openpi/pull/340)).
- **Minimal committed E2E policy** — pruned redundant E2E specs to CI-pinned/baseline suites (`smoke`, `durableGate`, `adeSurfaces`) while keeping feature QA specs local and gitignored ([`#305`](https://github.com/heyhuynhgiabuu/openpi/pull/305), [`#306`](https://github.com/heyhuynhgiabuu/openpi/pull/306)).

### Fixed

- **Packaged Anthropic OAuth & expired-token sign-in UX** — registered `pi-ai` lazy OAuth flow loaders in Electron main so bundled builds include provider OAuth chunks, and rendered expired OAuth refresh errors as an actionable **Sign in** card ([`#332`](https://github.com/heyhuynhgiabuu/openpi/pull/332), [`#334`](https://github.com/heyhuynhgiabuu/openpi/pull/334)).
- **Security hardening, Git/worktree & cross-platform reliability** — hardened IPC boundaries, git pathspec/ref validation, protected-path discard guards, theme symlink containment, subfolder Git workspaces, rename/untracked diff accuracy, hunk-preserving commits, macOS reopen service rebinding, Windows/SSH path handling, remote workspace label persistence, and subagent child activity attribution to root sessions ([`#210`](https://github.com/heyhuynhgiabuu/openpi/pull/210), [`#213`](https://github.com/heyhuynhgiabuu/openpi/pull/213), [`#218`](https://github.com/heyhuynhgiabuu/openpi/pull/218), [`#219`](https://github.com/heyhuynhgiabuu/openpi/pull/219), [`#263`](https://github.com/heyhuynhgiabuu/openpi/pull/263), [`#268`](https://github.com/heyhuynhgiabuu/openpi/pull/268), [`#291`](https://github.com/heyhuynhgiabuu/openpi/pull/291), [`#295`](https://github.com/heyhuynhgiabuu/openpi/pull/295), [`#297`](https://github.com/heyhuynhgiabuu/openpi/pull/297), [`#326`](https://github.com/heyhuynhgiabuu/openpi/pull/326), [`#331`](https://github.com/heyhuynhgiabuu/openpi/pull/331)).
- **SolidJS 2.0 reactivity & durable session stability** — fixed reactive JSX prop scoping crashes and Preview tab freezes, preserved worktree/session metadata on reopen without credentials, prevented stale history requests from clearing active loading state, and fixed `useAppFileManager` session-switch/snapshot races ([`#186`](https://github.com/heyhuynhgiabuu/openpi/pull/186), [`#188`](https://github.com/heyhuynhgiabuu/openpi/pull/188), [`#225`](https://github.com/heyhuynhgiabuu/openpi/pull/225), [`#227`](https://github.com/heyhuynhgiabuu/openpi/pull/227), [`#239`](https://github.com/heyhuynhgiabuu/openpi/pull/239), [`#337`](https://github.com/heyhuynhgiabuu/openpi/pull/337)).

## [0.7.0] - 2026-12-10

- Lockstep upgrade to `@earendil-works/*@1.9.0`, Phase 9.2 interactive SSH remote terminals and read-only remote FileTree, Phase 9.3 read-only SSH remote Git inspection and read-only file preview, subfolder SSH FileTree Git badges, live Linux `sshd` verification, and Windows CI reliability fixes.

### Added

- **Phase 9.2 SSH remote terminal & read-only remote FileTree** — opens interactive remote PTY shells over `@earendil-works/pi-env@1.9.0` (`openTerminal` + `StringDecoder('utf8')`, resize, clean exit) inside the integrated terminal panel, and populates the sidebar FileTree for `ssh://` workspaces via `ExecutionEnv.listFiles()` with `listDir()` fallback and read-only guards ([`#164`](https://github.com/heyhuynhgiabuu/openpi/pull/164), `11a3fd2`).
- **Phase 9.3 read-only SSH remote Git inspection & read-only file preview** — enables the `Changes` tab, Split Diff viewer, branch badge, and manual Refresh for `ssh://` workspaces over `ExecutionEnv.exec(['git', ...args])` (argv array, never shell interpolation) with strict `sanitizeGitRef` / `sanitizeRelativeGitPath` validation, repo-root resolution (`rev-parse --show-toplevel`), fail-closed oversized-output handling, and all Git mutations kept strictly `localOnly`; enforces real read-only mode in `FilePreviewPane` (`edit`, `split`, Find bar, and hotkeys) ([`#168`](https://github.com/heyhuynhgiabuu/openpi/pull/168), `07b8ca7`).
- **Subfolder SSH FileTree Git badges & live Linux `sshd` E2E verification** — maps repo-root Git status paths onto subfolder SSH workspaces (`buildWorkspaceStatusMap`) for accurate `M/A/D/R` FileTree badges, and adds an opt-in live Docker Linux `sshd` E2E suite (`OPENPI_LIVE_SSH=1`) verifying TOFU host verification, gzipped daemon decompression/boot, interactive PTY resize/exit, preview, FileTree badges, and remote Git diffs end-to-end ([`#170`](https://github.com/heyhuynhgiabuu/openpi/pull/170), `18489f3`).

### Changed

- **Lockstep `@earendil-works/*` 1.9.0 upgrade** — upgraded `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/pi-env`, `@earendil-works/pi-codemode`, `@earendil-works/pi-mcp`, `@earendil-works/pi-schema`, and `@earendil-works/chord` from `1.8.0` to `1.9.0`, simplified `remoteEnvManager.ts` onto `sshConnection({ ...target, binary })` with awaited `Connection.close()`, and restricted undeclarable MCP tools to `callers: ['tools']` ([`#162`](https://github.com/heyhuynhgiabuu/openpi/pull/162), `cc640c4`).

### Fixed

- **Windows CI reliability & package manager maintenance** — fixed `scripts/ensure-electron.mjs` to resolve `@electron-internal/extract-zip` with `tar -xf` fallback, hardened `tests/gitHostFileTree.test.ts` timeouts, added `@earendil-works/pi-codemode` to `electron/pi/packageManager.ts`, and extracted `mergeConversationBranches` to keep `multiHarness.ts` below 300 LOC ([`#166`](https://github.com/heyhuynhgiabuu/openpi/pull/166), `2728982`).
- **Terminal pane exit propagation** — wired `TerminalPane` to invoke `props.onExit?.(props.id)` when local or remote PTY sessions exit ([`#168`](https://github.com/heyhuynhgiabuu/openpi/pull/168), `07b8ca7`).

## [0.6.0] - 2026-12-10

- Complete cutover to a pure Durable-native runtime (`@earendil-works/pi-durable@1.8.0` in Electron main, zero `pi-coding-agent` / `pi-tui` / sidecar / `better-sqlite3`), unified `openpi.sqlite` on Node built-in `node:sqlite`, Durable Session Map & Native Subagents UI, and Phase 9.1 SSH Remote Workspaces via `@earendil-works/pi-env`.

### Added

- **Durable-native Electron main runtime (`MultiDurableHarness`)** — hosts a single multi-conversation `@earendil-works/pi-durable@1.8.0` harness directly in Electron main with zero sidecar subprocess, `OpenPiConversationView` Zod contract, and `@earendil-works/chord/delta` patch streaming across both Desktop IPC and the Phase 9 PWA ([`#122`](https://github.com/heyhuynhgiabuu/openpi/pull/122), [`#140`](https://github.com/heyhuynhgiabuu/openpi/pull/140), [`#142`](https://github.com/heyhuynhgiabuu/openpi/pull/142), [`#144`](https://github.com/heyhuynhgiabuu/openpi/pull/144), `0e9fef2`, `16c287e`, `a71a8c2`, `2349a32`).
- **Unified `openpi.sqlite` on `node:sqlite`** — consolidated session index, durable conversations, and model metadata into a single `openpi.sqlite` via `@earendil-works/chord/sqlite/node` with a single write queue and startup `pi_*` purge ([`#138`](https://github.com/heyhuynhgiabuu/openpi/pull/138), `eaed8a9`).
- **Direct `@earendil-works/pi-ai` models runtime & keychain credentials** — added Electron `safeStorage` `SafeStorageCredentialStore` with one-way `auth.json` import, `SqliteModelsStore`, Zod-validated `models.json` custom provider overlay, and pure `settingsStore` ([`#132`](https://github.com/heyhuynhgiabuu/openpi/pull/132), [`#134`](https://github.com/heyhuynhgiabuu/openpi/pull/134), [`#136`](https://github.com/heyhuynhgiabuu/openpi/pull/136), `657b490`, `1d7a24c`, `e3192cc`).
- **Durable parity: `AGENTS.md`, Codemode, HTTP MCP, policy & pre-apply review, and lossless JSONL v3 import** — wired context files, `@earendil-works/pi-codemode`, stdio + HTTP MCP, partial-hunk pre-apply review, soft/scope policy confirms, and idempotent JSONL v3 session import directly into the durable harness ([`#124`](https://github.com/heyhuynhgiabuu/openpi/pull/124), [`#126`](https://github.com/heyhuynhgiabuu/openpi/pull/126), `500c001`, `2716063`).
- **Durable Session Map & Trajectory (`/map`)** — full branch tree, trajectory ledger, entry deep-links, and branch switching for `durable://` conversations ([`#152`](https://github.com/heyhuynhgiabuu/openpi/pull/152), `8e6b662`).
- **Native Subagents UI** — added durable `openpi.subagents` extension, `SubagentRegistryDoc` watch projection, live `SubagentWidget`, `SubagentToolRow`, `SubSessionBreadcrumb`, cancel IPC, and strict child-session authorization ([`#128`](https://github.com/heyhuynhgiabuu/openpi/pull/128), [`#154`](https://github.com/heyhuynhgiabuu/openpi/pull/154), `e6472fa`, `29f19a3`).
- **Phase 9.1 SSH Remote Workspaces (`ssh://`)** — connect to remote Linux hosts via `@earendil-works/pi-env` with an explicit TOFU trust modal (`SshWorkspaceModal`), SQLite `remote_targets` CRUD, remote sessions and read-only file inspection, POSIX-normalized remote write policy and pre-apply review, local-only guards for host-local actions, and notarization-safe `.gz` remote daemon packaging ([`#156`](https://github.com/heyhuynhgiabuu/openpi/pull/156), `697cbfe`).

### Changed

- **Zero-legacy runtime cutover** — removed `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `better-sqlite3`, the legacy SDK runtime toggle, the sidecar subprocess bridge, and legacy `extensionCompat` / `piTaskArtifacts` shims, locked by confinement tests ([`#130`](https://github.com/heyhuynhgiabuu/openpi/pull/130), [`#146`](https://github.com/heyhuynhgiabuu/openpi/pull/146), [`#148`](https://github.com/heyhuynhgiabuu/openpi/pull/148), [`#150`](https://github.com/heyhuynhgiabuu/openpi/pull/150), `a86e92b`, `d52791e`, `2b3a7a3`, `cf32877`).
- **Retired legacy package install/remove in `PackagesPane`** — replaced legacy npm/git package installer controls with a read-only view pointing to Skills, Prompts, and MCP, and pruned dead `.pkg-*` styles and orphaned components ([`#158`](https://github.com/heyhuynhgiabuu/openpi/pull/158), [`#159`](https://github.com/heyhuynhgiabuu/openpi/issues/159), `a7a67c3`).

### Fixed

- **macOS `HOME`-sandboxed agent directory resolution** — `getAgentDir()` now uses `os.homedir()` instead of `app.getPath('home')` (which ignores `process.env.HOME` on macOS Electron), fixing sandboxed launches and live `durablePrompt.spec.ts` E2E verification ([`#159`](https://github.com/heyhuynhgiabuu/openpi/issues/159)).
- **Post-Stage-4 hardening & clean-checkout typecheck** — added durable main-host command integration tests, hardened confinement guards, migrated `durablePrompt.spec.ts` to read-only `DatabaseSync` on `openpi.sqlite`, and added `skipLibCheck` to `tsconfig.node.json` ([`#158`](https://github.com/heyhuynhgiabuu/openpi/pull/158), [`#159`](https://github.com/heyhuynhgiabuu/openpi/issues/159), `a7a67c3`).

## [0.5.0] - 2026-12-08

- Opt-in mobile PWA prompt/steer/follow-up/abort controls (Phase 9.4), read-only MCP/codemode/tool-search status inspection, Electron 45.6.1 + N-API `better-sqlite3` 13.2.0 with single-architecture packaging, and Git branch-scope diff alignment.

### Added

- **Remote PWA prompt, steer, follow-up, and abort controls (Phase 9.4)** — opt-in mobile control toggle (`controlEnabled`, fail-closed on relaunch/disable) in **Settings → General → Remote**, paired-device `POST /api/session/prompt|steer|follow-up|abort` endpoints with live SSE `control_update` capabilities, and a mobile composer in the PWA (`docs/decisions/2026-12-08-remote-prompt-phase-9-4.md`) ([`#106`](https://github.com/heyhuynhgiabuu/openpi/pull/106), `66bdcc6`).
- **Read-only MCP, codemode, and tool-search status inspection** — compact status card in **Customizations → Extensions** surfacing built-in status chips and configured `~/.pi/agent/mcp.json` / `<cwd>/.pi/mcp.json` servers with strict secret stripping (`env`, `headers`, `url`, `args`, and raw JSON parse snippets never cross IPC) and SDK/durable runtime-accurate trust gating ([`#108`](https://github.com/heyhuynhgiabuu/openpi/pull/108), `325c5b9`).

### Fixed

- **Git branch-scope diff consistency** — `branch` scope diff reads now resolve `git merge-base <base> HEAD` for `oldContent` and `HEAD:<path>` for `newContent`, matching `git diff <base>...HEAD` even when the working tree is dirty or the base branch has advanced ([`#116`](https://github.com/heyhuynhgiabuu/openpi/pull/116), `43380e8`).
- **Electron 45 clipboard & unsigned macOS notifications** — awaited async `clipboard.writeText` in `COPY_LAST_ASSISTANT_TEXT` and hardened `showSystemNotification` with a `'failed'` listener and `try/catch` for unsigned macOS `UNNotification` builds ([`#112`](https://github.com/heyhuynhgiabuu/openpi/pull/112), `3c09a6b`).

### Changed

- **Electron 45.6.1 & `better-sqlite3` 13.2.0 (N-API)** — upgraded Electron from `41.6.0` to `45.6.1` and migrated `better-sqlite3` to `13.2.0` (`node-addon-api`), removing 24 transitive `prebuild-install` packages and the obsolete `electron-rebuild` `postinstall` step ([`#112`](https://github.com/heyhuynhgiabuu/openpi/pull/112), [`#114`](https://github.com/heyhuynhgiabuu/openpi/pull/114), `3c09a6b`, `38d45cc`).
- **Single-architecture `better-sqlite3` packaging** — added an `electron-builder` `afterPack` hook (`scripts/pruneBetterSqlitePrebuilds.cjs`) and extended `scripts/verifyMacPackage.mjs` to ship only the target platform/arch `.node` prebuild (~14.5 MB saved per installer) ([`#114`](https://github.com/heyhuynhgiabuu/openpi/pull/114), `38d45cc`).
- **300-LOC modularization** — split the top 10 oversized handwritten modules (`FileTree.tsx`, `electron/git/ipc.ts`, `keybindings.ts`, `Composer.tsx`, `sidecarHost.ts`, `FilePreviewPane.tsx`, `useComposerPickers.ts`, `SessionMap.tsx`, `CustomizationsModal.tsx`, `sessionEvents.ts`) into focused single-purpose files (`<= 300` LOC each) with zero behavior change ([`#110`](https://github.com/heyhuynhgiabuu/openpi/pull/110), [`#118`](https://github.com/heyhuynhgiabuu/openpi/pull/118), `f54c7e2`, `234ecad`).

## [0.4.0] - 2026-12-08

- Default cutover to Pi 1.8.0's durable SQLite runtime with Settings runtime switching, a Tailwind v4 Light/Dark design system, Vite 8 + Vitest 5 toolchain, and SolidJS 2.0.5 + Kobalte 2.1.0.

### Added

- **Durable runtime (`@earendil-works/pi-durable` 1.8.0)** — SQLite-backed durable conversations with native `Conversation.watch()` live projection, crash-resumable runs, JSONL v3 import/export, MCP/codemode/tool-search parity, global extension model providers, and `beforeTool` pre-apply review gating ([`#34`](https://github.com/heyhuynhgiabuu/openpi/pull/34), [`#70`](https://github.com/heyhuynhgiabuu/openpi/pull/70), [`#79`](https://github.com/heyhuynhgiabuu/openpi/pull/79), [`#90`](https://github.com/heyhuynhgiabuu/openpi/pull/90), `39a4290`).
- **Default runtime cutover & Settings selector** — new sessions now run on the durable runtime by default, with an honest **Settings → General → Agent runtime** selector (`Durable (default)` / `Pi SDK (legacy)`) and per-extension durable compatibility badges/warnings in **Customizations → Extensions** ([`#95`](https://github.com/heyhuynhgiabuu/openpi/pull/95), [`#102`](https://github.com/heyhuynhgiabuu/openpi/pull/102), `2f201c4`, `f0ee906`).
- **Tailwind CSS v4 design system & unified 4-engine theme** — rebuilt renderer styling on Tailwind v4 with reactive Light/Dark synchronization across UI tokens, CodeMirror 6, xterm.js, and `@pierre/diffs`, plus Light Mode and UX polish ([`#97`](https://github.com/heyhuynhgiabuu/openpi/pull/97), `39a4290`).

### Fixed

- **Streaming & tool-card integrity** — preserved live messages when initial history loads merge over streaming events, patched tool cards by call ID, and surfaced refused tool calls as visible cards ([`#73`](https://github.com/heyhuynhgiabuu/openpi/pull/73), [`#74`](https://github.com/heyhuynhgiabuu/openpi/pull/74), [`#94`](https://github.com/heyhuynhgiabuu/openpi/pull/94), `0ec5752`, `1a7c519`, `19256f8`).
- **Packaging, restore, and cross-platform stability** — shipped the pre-apply review gate to packed installs, pinned explicit runtime preference on session restore, refused Windows reserved device store IDs, flushed Solid 2 `branchLeafId` reset before history loads on session ready, and fixed 64-bit Windows NTFS `ino` test precision ([`#77`](https://github.com/heyhuynhgiabuu/openpi/pull/77), [`#81`](https://github.com/heyhuynhgiabuu/openpi/pull/81), [`#100`](https://github.com/heyhuynhgiabuu/openpi/pull/100), [`#102`](https://github.com/heyhuynhgiabuu/openpi/pull/102), `c31f3e3`, `d7bb33e`, `424b17a`, `f0ee906`).
- **Release workflow hardening** — gated publishing strictly on pushed tags with scoped `publish` write permissions, added `dry_run` workflow dispatch, and migrated macOS arm64 builds off retired `macos-14` runners to `macos-15` ([`#82`](https://github.com/heyhuynhgiabuu/openpi/pull/82), [`#83`](https://github.com/heyhuynhgiabuu/openpi/pull/83), [`#92`](https://github.com/heyhuynhgiabuu/openpi/pull/92), `17608f0`, `9c9d8e7`, `410b6ed`).

### Changed

- **Pi 1.8.0 family upgrade** — upgraded `@earendil-works/pi-coding-agent`, `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, and `@earendil-works/pi-tui` to `1.8.0` ([`#24`](https://github.com/heyhuynhgiabuu/openpi/pull/24), [`#97`](https://github.com/heyhuynhgiabuu/openpi/pull/97), `c981fbe`, `39a4290`).
- **SolidJS 2.0.5 & Kobalte 2.1.0 migration** — migrated renderer and PWA to `solid-js@2.0.5`, `@solidjs/web@2.0.5`, `@kobalte/core@2.1.0`, `virtua@0.56.0`, `@solidjs/vite-plugin@3.0.1`, and an internal Lucide icon wrapper (`src/lib/icons.tsx`) ([`#100`](https://github.com/heyhuynhgiabuu/openpi/pull/100), `424b17a`).
- **Vite 8 Rolldown toolchain & bundle diet** — upgraded to Vite 8, `electron-vite` 6, and Vitest 5; cut the initial renderer entry bundle by >80% via lazy loading and domain-split IPC schemas; added automated Linux `durableGate.spec.ts` E2E verification in CI ([`#86`](https://github.com/heyhuynhgiabuu/openpi/pull/86), [`#93`](https://github.com/heyhuynhgiabuu/openpi/pull/93), [`#97`](https://github.com/heyhuynhgiabuu/openpi/pull/97), `d621ac7`, `04e27bc`, `39a4290`).

## [0.3.0] - 2026-10-02

- Review agent gates from a phone with the read-only remote PWA, and ride Pi 1.0.0 with built-in MCP, codemode, and tool-search under the hood.

### Added

- **Remote gate review (P0)** — an opt-in, read-only remote surface: an authenticated HTTP server with a pending-gate registry (`ea6c0b3`, `cb07106`), read models plus an SSE stream (`7bb0b11`), and an installable PWA with its own Settings surface (`8dc2c77`). Desktop confirmations and pre-apply reviews are bridged into the gate registry (`a5c1b9e`, `40f0e06`), so you can approve or reject a waiting agent from another device, with the reviewed diff shown right on the gate card (`878122b`, `b638cf4`). Gates withdraw when the prompt ends (`b6e97f8`), reconnects are stateful (`3df992a`), and a 401 resets the client cleanly (`1c2c12e`).
- **Pre-apply review covers `write`** — file writes route through the same hunk-by-hunk review the edit gate uses, instead of applying unseen (`3fcb5d7`).
- **Terminal context in steering** — the visible terminal's recent lines can feed steering context, with snippets that follow terminal ownership across tab switches (`3cb1c88`, `1122f85`).

### Fixed

- **Git reads survive `color.ui=always`** — patch/numstat reads (`#12`, `4c722bf`) and branch/history reads (`#14`, `83020cc`) pass `--no-color`, so the current branch, ref lists, and the history graph parse correctly when color is forced on.
- **Summarization and toolResult usage get their own rows** — per-model usage no longer lumps them into assistant rows (`#11`, `8b90fa8`).
- **Confirm windows verify identity against Linux inode reuse** — a recycled inode could make a stale window pass as the privileged one (`9b36cc8`).
- **The live task tray's elapsed timer keeps running** (`7ba55bf`).

### Changed

- **Pi SDK 0.86.1 → 1.0.0** — `pi-ai`, `pi-coding-agent`, and `pi-tui` move to exact 1.0.0 pins (TypeBox stays aligned). The obsolete `pi-server` packaging workaround is gone, the sidecar/provider path follows Pi's normalized `TranscriptContext`, and Pi's built-in extensions — MCP, codemode, tool-search — are available through the embedded SDK (OpenPi has no dedicated surface for them yet). The TS7-native shipped declarations are consumed fine by the current toolchain.
- **Pi session inspection** — system-message patches and standalone usage entries from JSONL v3 are preserved for prompt/tool replay and token accounting without turning Pi's internal metadata into ordinary conversation rows; usage index rows now retain honest entry roles, with assistant messages representing turns.
- **Pi updater compatibility** — development installs update the complete supported Pi family in one exact-version transaction and select only an available manager matching the lockfile; packaged read-only bundles direct users to update OpenPi, and unvalidated Pi versions get a clear message.
- **Dependency hardening** — regenerated npm and pnpm locks carry patched `js-yaml` 4.3.2 and protobufjs 7.6.6 resolutions; the npm path is authoritative for CI and was repaired from a corrupted mixed package-manager tree.
- **Maintainer/CI** — the release workflow can be dispatched on a tag ref (`098ccb2`), and the renderer consumes `@pierre/diffs` 1.4.3 per the npm lockfile (`046e8ba`).

## [0.2.14] - 2026-09-16

- Session export, a trajectory ledger, and the real pi-task agent catalog in the composer; broken extensions now surface errors, and protected paths cover rename, copy, and format.

### Added

- **Real pi-task agent catalog in the composer** — `@mention` agent suggestions are no longer a hardcoded list of five: OpenPi asks pi-task's own discovery for the effective catalog (bundled agents overridden by `~/.pi/agent/agents/*.md`, then `<workspace>/.pi/agents/*.md`), so the picker shows exactly what the `task` tool can run, with source badges (bundled/global/project) and a read-only marker for agents whose frontmatter denies mutating tools. Hidden agents stay hidden; with pi-task not installed the list is empty instead of lying.
- **`/export-session`** — export the active session to a folder you pick: an exact byte-for-byte copy of the Pi session JSONL (every branch, compaction, and parentId preserved), any pi-task sub-sessions referenced by task results, and a `manifest.json` with SHA-256 checksums. The bundle warns that raw prompts and tool output may contain secrets; the exported folder is revealed in your file manager.
- **Trajectory ledger in the session map** — the `/map` overlay gains a Tree/Trajectory toggle: the trajectory view lists the branch the session is on in conversation order with per-entry timing, token, and cost metrics from OpenPi's indexer, filterable by text, with totals for the shown rows. Clicking a message jumps the conversation to it (same loaded-entry guard as the map); metadata rows like compactions show freed tokens.

### Fixed

- **Broken extensions no longer vanish silently** — when an extension fails to load (throwing factory, wrong export), OpenPi now shows an error card in the conversation and logs it, instead of starting the session with tools, commands, or providers mysteriously missing. Resource conflicts between extensions (same tool or command name) are surfaced through the same card. (Investigation also cleared the sidecar's TypeScript extension support: a `.ts` extension with a complete provider config loads and registers fine.)
- **Protected paths now guard rename, copy, and format** — the confirmation gate covered writes, edits, and deletes, but renaming or copying a file to a protected path and formatting a protected file went straight through. All three require the same confirmation now, and a rename target is re-checked (dev/ino) after the save dialog in case the path was swapped while it was open. (`d51b68e`)
- **Git panel counts both halves of a staged-then-modified file** — a file with staged changes that was edited again (`MM`) showed only the staged delta in its `+N/-N` row; the working-tree changes are now included in the same row. (`cca8e75`)
- **Diff line counts no longer misread content as diff headers** — a content line that begins with `-- ` or `++ ` was counted as a removal or addition, and lines outside hunks leaked into counts. Counting now tracks hunk state, and main and the renderer share one counter so the Git panel and the review cannot disagree about the same patch. (`1e0f72e`, `7f1eb57`, `0c17cfa`)
- **Review snapshots and Git IPC hardened** — review snapshot and revert reads re-check containment and refuse a path swapped for a symlink mid-review, generated commit messages are schema-validated at the IPC boundary, and aborting a run now cancels a pending pre-apply review instead of leaving it waiting. (`9b22f73`)
- **The Customizations panel lists the extensions Pi actually loads** — `.js` entry files, a subdirectory's `index.js`, paths resolved against `<cwd>/.pi`, and symlinked entries now appear; a dangling symlink no longer takes the whole inventory down. (`7c1764b`)
- **Skill frontmatter is stripped the way Pi strips it** — a SKILL.md with CRLF line endings leaked `\r` into the attached-skill block, and an indented `---` was swallowed along with the lines under it. (`0c8ec9d`)
- **Switching themes clears colours the new theme omits** — applying theme B after theme A kept A's `--accent`, `--surface-card` and `--hairline` for every token B omits, and persisted them; the stored palette is also validated before use. (`d411441`)
- **Session sidebar labels survive hostile input** — a tool named `toString` handed the renderer a non-string label, an unparseable timestamp rendered "NaNmo", and 11 of 23 `claude-*` model ids fell through uncompacted. (`9a0a253`)
- **A truncated session file no longer aborts indexing** — a `{ type: 'message' }` line with no payload threw and took down session indexing for the whole scope; such entries are skipped now. (`1cc0c57`)
- **Search highlights landed on the wrong characters** — the native file index reports match ranges as byte offsets, and the renderer highlights character indices, so every content-search highlight covered one extra character and drifted right on any line with non-ASCII text before the match (accented Vietnamese text, for example). Ranges are converted before they leave the main process. (`3e58357`)
- **The search fallback ignored the options the UI sends** — when the native index is unavailable, a regex search ran as a literal one (so `\d+` matched the text `\d+` and missed real digits), only one match per file was returned, and the time budget did not bound the walk. It now matches the native defaults, skips files above the size the index would skip, and honours the budget. (`3e58357`)
- **Commit message suggestions no longer misread the staged set** — a file whose name merely contains "test" or "spec" (for example `latestStatus.ts`) was typed as a test change, every `.pi/` change was typed as CI, a commit of only conflicted files produced an empty subject, a conflicted file was left out of the counts when mixed with other changes, and an agent reply that was only a code block produced an empty subject. Scope detection also follows the current `electron/git/` and `electron/pi/` layout. (`0a1102d`)

### Changed

- CI now drives the real Pi sidecar end-to-end on every push: a shipped-path test boots the bundled sidecar, loads a fixture extension through the real resource loader, and asserts the full event order (including extension-error delivery), alongside the smoke/e2e suites in the CI matrix. (`c54b30f`, `7670016`)
- Internal: the largest modules (sidecar entry, session hook, usage dashboard, app root, conversation workspace, git/usage read models) were split into focused modules under the 300-line cap with no behavior change. (`7b235e5`, `163ff6c`, `5e4db37`, `08a382b`, `9dec43f`, `ace1b0d`)

## [0.2.13] - 2026-09-14

### Fixed

- **Summarization calls count in session totals** — Pi records the usage of a compaction or branch-summary call on the entry itself, and its session format counts that usage in the session token and cost totals; OpenPi read only assistant messages, so sessions that compacted under-reported tokens and cost. Per-turn usage attributes that call to the turn whose context was summarized, so per-turn rows still add up to the session total and "Turns" stays a count of assistant turns. A conversation's per-message token total now uses the component sum like the dashboard and Pi's own session totals, which changes the number shown for the ~0.5% of messages whose provider total disagrees. Stored usage is recomputed on the next index. (`b70d657`)

- The review snapshot's second read re-resolves the path before reading it, so a file swapped for a symlink between a tool's start and end events cannot put outside content into the review diff. (`7a8e49b`)
- The pre-apply gate's turn-scoped "skip review" is cleared when a session starts, so a new, resumed, forked, or reloaded session cannot inherit it. (`1609ae3`)
- Two workspace-path tests assumed POSIX `O_NOFOLLOW` semantics and failed the Windows release job, which is why v0.2.12 was tagged but never published. They now assert the refusal without pinning the errno, and keep asserting that the file outside the workspace is untouched. (`1816210`)

### Changed

- CI runs the test suite on Windows, so a POSIX-only assumption fails before a tag is pushed instead of after. (`1816210`)

### Beta caveats

- v0.2.12 was tagged but never published — its Windows release job failed on the test assertions above — so this is the first release carrying those fixes.
- The pre-apply gate stays opt-in (**Settings → General → Agent policy**, or `OPENPI_PREAPPLY_REVIEW=1`), and `bash` writes stay ungated.
- `write` is still whole-file allow/deny through a text confirm; routing it through the review modal is still open.
- The gate's end-to-end check needs a model, so it stays manual; CI covers it per seam.

## [0.2.12] - 2026-09-14

_Not published: the Windows release job failed on two test assertions that assumed POSIX `O_NOFOLLOW`. The fixes ship in 0.2.13._

Fixes for the pre-apply review gate and the review workspace boundary, found by new tests and an independent audit of the 0.2.11 code.

### Fixed

- **Deleting and truncating edits are reviewed again** — an `edit` that removes a block (`newText: ''`) and a `write` with empty content looked like a call with nothing to review, so the two shapes that do the most damage skipped the gate entirely; a call that mixed a deletion with a replacement skipped all of its hunks. (`3c00da9`)
- **A `write` review no longer expires after two minutes** — it used Pi's dialog default and then told the model the user had denied a change they were never asked about. It now waits the same ten minutes as the hunk review and refuses with "did not approve this change", which is true for a denial and an expiry alike. (`3c00da9`)
- **Review can no longer reach outside the workspace through a symlink** — the Review tab had its own path check, and it was lexical only, so a workspace symlink pointing outside passed it: a snapshot could read an outside file and a revert could overwrite one. Both now go through the same containment authority as file IPC, which also refuses symlinked components. (`3e3b874`)
- **IPC events registered with `handleOnce` or `once` were not sender-checked** — the wrapper guarded `handle` and `on` only. All four registration paths share one guard now. (`3e3b874`)
- Opening a directory as a file reported "Workspace file changed during authorization"; a non-file path now says what it is. (`3e3b874`)

### Changed

- New tests cover the workspace path authority, the review snapshot reader, and the IPC sender check (35 tests), including the frame-URL conjunct that deleting left every test green before. Test count 535 → 575. (`3e3b874`, `3c00da9`)

### Docs

- `STATUS.md` records the manual live check of the gate and the follow-ups the audit left open. (`b02ce20`, `77a48d0`)

### Beta caveats

- The pre-apply gate stays opt-in (**Settings → General → Agent policy**, or `OPENPI_PREAPPLY_REVIEW=1`), and `bash` writes stay ungated.
- `write` is still whole-file allow/deny through a text confirm. Routing it through the review modal, so an expiry can be reported and an explicit denial left alone, is still open.
- The gate's end-to-end check needs a model, so it stays manual; CI covers it per seam.

## [0.2.11] - 2026-09-14

Pre-apply review lands: Pi asks before it writes a file, and OpenPi lets you choose which parts of an edit to keep.

### Added

- **Pre-apply review** — an opt-in gate that stops Pi's `edit`/`write` before the write lands. Turn it on in **Settings → General → Agent policy** (or `OPENPI_PREAPPLY_REVIEW=1`) and restart OpenPi; Pi then reports the refusal back to the model instead of failing silently. (`a0bfece`)
- **Hunk review** — inside OpenPi an `edit` opens a review modal with one checkbox per hunk. Unselected entries are dropped from the tool call, so Pi's own tool applies exactly what you kept, and its result diff tells the model what was skipped. (`eee936b`)
- **Skip the rest of the turn** — a checkbox in the review stops further prompts until the turn ends, so a multi-file refactor does not become ten modals. (`f268d26`)
- **Task cards** — clicking a `task` row expands phase, tool-call count, duration, and a result preview, with a separate **Open sub-session** action; a running background task can be cancelled from its card. (`bdb0ff9`, `0c782e4`)

### Fixed

- **Edits never reached the review** — the gate read a top-level `oldText`/`newText` that Pi's `edit` does not send; the tool takes `edits[]`. The gate silently did nothing for edits and only worked for `write`. (`fbe4c17`)
- **An unanswered review failed silently** — after Pi's two-minute dialog default the change was denied while the modal stayed on screen, so clicking Apply did nothing. The review now waits ten minutes, closes when its prompt ends, and reports an unanswered review instead of letting the edit vanish. (`f268d26`)
- **Denying was treated as not answering** — "Deny all" now tells the model the change was refused, and no longer raises an unanswered-review warning. (`c0bbe32`)
- **An unreadable file was called new** — a binary or oversized file that review cannot read was previewed as `create` with no diff, i.e. a blind overwrite; it now reads `overwrite · current content not previewable`. (`2a32e44`)

### Changed

- Boolean settings in the General pane share one implementation, and the section component is generic over its key union, which removed six type assertions. (`8e05624`)
- `ctx.ui` prompt session events now carry the request id and are declared in the session event schema instead of relying on the open extension branch. (`f268d26`)

### Docs

- `STATUS.md` and `ROADMAP.md` record the pre-apply review decision, how to enable it, and what stays ungated.

### Beta caveats

- Pre-apply review covers Pi's `edit` and `write` tools; `bash` can still write files unreviewed.
- Per-hunk selection applies to `edit`. `write` is whole-file allow/deny, because a rewrite has no hunk to drop.
- The Settings toggle is read when the Pi sidecar starts, so it takes effect after restarting OpenPi.
- The review has no end-to-end test against a live model yet; it is covered per seam (Pi extension loader, sidecar bridge, IPC, component).

## [0.2.10] - 2026-09-14

### Added

- **Session map** — `/map` opens an overlay of the whole session tree: every root-to-leaf branch, the leaf the session is on, and the fork points. Arrow keys and Home/End move the cursor, Enter jumps the conversation to that entry, and a text filter narrows the list while branch numbers stay stable.
- **Branch switching** — `Shift+Enter` on an entry, or its row action, continues the session from that entry without leaving the session file, using Pi's own tree navigation. The abandoned branch stays in the JSONL, and picking a user message puts its text back in the composer for editing.
- **Live session map** — the map refreshes while Pi writes entries, and its "current" marker follows a branch switch.

### Fixed

- **Review totals** — last-turn `+N/-N` no longer drops changed lines whose own text starts with `++` or `--`.
- **Hunk failure reporting** — a failed Keep/Revert on a hunk now reports next to that hunk instead of only in the pane banner.
- **Stale branch leaf** — a leaf left over from a previous session is cleared when another session opens, instead of travelling to the next session's history and tree requests.

### Changed

- **Branch-aware reads** — session history and the session tree accept the leaf to read along, so the conversation shows the branch that is actually current.
- **Phase 7 cleanup** — dead review state, run-metric fields and an unreachable capture branch removed; the branch-switch request no longer carries an unused summary flag.

### Docs

- **Status surface** — `STATUS.md` records Phase 7 P0 as shipped and the session map as unreleased; its version heading had drifted to v0.2.7.

### Beta caveats

- macOS notarization and Windows code signing remain unconfigured; live provider OAuth flows remain unverified with real credentials.
- Pi SDK pinned at 0.85.0 — `pi-coding-agent` imports `@earendil-works/pi-server` without declaring it, so OpenPi hosts it as a direct dependency until upstream fixes packaging.
- The session map's branch switch is covered per seam (wire contract, IPC, tree builder, component) but has no end-to-end test yet.

## [0.2.9] - 2026-09-14

### Fixed

- **New session history** — opening a freshly created session no longer fails with an `ENOENT` error while Pi is still flushing its JSONL file; the session shows an empty history until the first assistant reply persists it. ([#7](https://github.com/heyhuynhgiabuu/openpi/issues/7))
- **Lint suppressions** — 20 `biome-ignore` comments left over from the oxlint migration were replaced by working oxlint directives (16 suppressions restored) or removed; the warning backlog dropped from 844 to 827.

### Added

- **Live token/cost per turn** — the composer shows turns, tokens and cost for the current agent run, updating on every turn instead of only after the run finishes; the context percentage now refreshes per turn as well.
- **Hunk-level review** — Last turn changes can now be accepted or reverted one changed region at a time, next to the existing whole-file Keep/Revert. Created and deleted files stay whole-file, and diffs too large to split keep the file-level actions only.

### Changed

- **Review internals** — diff math, snapshot file access and the change store moved into focused modules (`agentReviewDiff`, `agentReviewFiles`, `agentReviewStore`); no behavior change.
- **Usage parsing** — one shared parser now normalizes provider usage payloads for both message rows and the new run totals.

### Docs

- **Remote access deferred** — decision record with the threat model and a read-only P0 scope, linked from the roadmap non-goals.

### Beta caveats

- macOS notarization and Windows code signing remain unconfigured; live provider OAuth flows remain unverified with real credentials.
- Pi SDK pinned at 0.85.0 — `pi-coding-agent` imports `@earendil-works/pi-server` without declaring it, so OpenPi hosts it as a direct dependency until upstream fixes packaging.

## [0.2.8] - 2026-09-04

### Added

- **Pi SDK 0.85.0** — extension UI prompts (confirm, select, input, editor) now emit session events and surface a waiting indicator in the composer hint and top bar while they block the agent. Model and thinking-level changes keep persisting as global defaults.
- **Tools settings** — new Tools section exposes Pi's `defaultTools`; clearing the list restores Pi's defaults instead of disabling every built-in tool.

### Changed

- **Lint and format toolchain** — Biome is replaced by oxlint 1.81.0 and oxfmt 0.66.0, with the anti-slop plugin vendored at `tools/oxlint/anti-slop`; CI and the pre-commit hook keep enforcing lint errors and formatting, and format-on-save (FORMAT_FILE) now formats via oxfmt.
- **Anti-slop staged rollout** — seven anti-slop rules enforce as errors on new code; seven legacy-backlog rules warn without failing CI while they are ratcheted down.

### Fixed

- **Waiting-prompt reactivity** — the composer hint now reacts immediately when an extension prompt starts or ends instead of freezing at mount.
- **Deterministic prompt teardown** — blocking extension prompts are settled when a session stops or reloads, so the waiting indicator can no longer linger.
- **Settings array removal** — removing the last entry of a string-array setting (for example `defaultTools`) now takes the tested delete-key path instead of writing an undefined value.

### Beta caveats

- **Packaging workaround** — Pi 0.85.0 imports `@earendil-works/pi-server` without declaring it, so OpenPi hosts it as a direct dependency until upstream fixes packaging.
- macOS notarization and Windows code signing remain unconfigured; live provider OAuth flows remain unverified with real credentials.

## [0.2.7] - 2026-08-12

### Added

- **Boundary regression coverage** — added a real Electron/Playwright smoke test for renderer hydration, context isolation, sandboxing, and Node access, plus production-adapter and IPC regressions for workspace, session, PTY, Git, and sidecar paths.
- **Validated sidecar protocol** — sidecar commands, responses, and Pi session events now have runtime schemas that reject malformed or mismatched messages before they reach the app UI.

### Changed

- **Desktop security hardening** — privileged IPC now accepts only the trusted renderer, pins Git, PTY, search, file, and session operations to main-owned workspaces, rejects symlink/traversal escapes, and formats files without shell interpolation.
- **Session lifecycle reliability** — session replacements are serialized across active requests, active state is suspended during reload/fork, stale responses are discarded, and failed replacements restore the prior session.
- **UI and performance cleanup** — improved dialog, navigation, session, tab, chart, and diff semantics for keyboard and assistive technology use; split usage modules and lazy-loaded the Homescreen to reduce the initial renderer payload.
- **Documentation synchronization** — updated the README, STATUS, and ROADMAP for the supervised Pi 0.84.1 sidecar, shipped trust controls, v0.2.7 beta status, and the real Electron smoke command.

### Beta caveats

- **Beta distribution and coverage** — macOS notarization and Windows code signing remain unconfigured, and coverage reporting is unavailable until `@vitest/coverage-v8` is installed. Live provider OAuth, device-code, and manual-code flows remain unverified with real credentials.

## [0.2.6] - 2026-08-12

### Added

- **Pi extension compatibility gate** — normal typechecking now compiles OpenPi's shipped task guard and desktop bridge against the installed Pi SDK.

### Changed

- **Pi SDK 0.84.1** — upgraded the coding agent, model runtime, TUI, and TypeBox dependencies together while preserving OpenPi's existing JSONL v3 session integration.
- **Atomic Pi updates** — in-app Pi updates now install matching `pi-coding-agent` and `pi-ai` versions in one package-manager operation.
- **Homebrew cask generation** — release automation now emits architecture-aware casks in the syntax expected by current Homebrew. (`29137ff`)

### Fixed

- **Session replacement safety** — active work is aborted before extension shutdown and disposal during reload, replacement, and stop; cleanup still completes when cancellation fails.
- **Provider credential synchronization** — credentials saved by Pi are reported as a partial success when synchronization fails, preventing unnecessary repeat sign-in attempts.
- **Pi 0.84 extension contracts** — the task guard reads the workspace from extension context, and workspace trust follows Pi's current result contract.
- **Production dependency advisories** — updated vulnerable `brace-expansion`, `js-yaml`, and DOMPurify paths; npm and pnpm production audits now report no findings.

### Beta caveats

- Real provider OAuth, device-code, and manual-code flows were not executed with live credentials; automated coverage validates OpenPi's authentication bridge and error classification.

## [0.2.5] - 2026-07-27

### Added

- **Intel macOS builds** — tagged releases now build native Apple silicon and Intel installers, normal CI verifies both runner architectures, and the Homebrew cask selects the correct installer. (`09f4039`)
- **Pi 0.82 provider sign-in** — provider setup supports OpenRouter, Kimi Code, xAI, Anthropic, OpenAI Codex, and GitHub Copilot account-login flows alongside API keys. (`079b086`)
- **Provider authentication smoke guide** — added a live-account release checklist with credential-free evidence rules for browser, device-code, manual-code, cancellation, logout, and restart behavior. (`d40edf2`)

### Changed

- **Pi SDK 0.82.1** — migrated provider and model state to Pi's shared `ModelRuntime`, preserving extension-registered providers across credential refreshes. (`079b086`)
- **pi-task 0.3.7 compatibility** — task history, terminal states, and sub-session navigation now follow pi-task's current artifact contracts while retaining legacy session-path fallback. (`2dd93f6`)

### Fixed

- **Provider login lifecycle** — prompt cancellation, duplicate prompt replacement, optional manual-code input, logout acknowledgement, and provider refresh now remain synchronized across the sidecar, Electron main, and renderer. (`d40edf2`)
- **Provider event boundary** — malformed login events are rejected before renderer delivery, and only valid HTTP(S) authentication URLs may open externally. (`d40edf2`)
- **Markdown sanitization and updater dependencies** — updated DOMPurify and electron-updater and added regressions for executable markup and unsafe attributes. (`d40edf2`)
- **Git diff diagnostics** — no-workspace warnings now include the requested path instead of printing a literal placeholder. ([#6](https://github.com/heyhuynhgiabuu/openpi/pull/6))
- **Release artifact validation** — tagged builds now reject package-version mismatches, missing installers, wrong architecture names, and unmatched release uploads, including electron-builder's `x86_64` Linux naming convention.
- **macOS update metadata** — release builds include architecture-specific ZIP updates and publish one combined manifest that selects the correct Apple silicon or Intel download.
- **Release credential scope** — the Homebrew tap token is available only to the tap detection, update, and verification steps.

### Beta caveats

- Real provider account flows were not executed for this release; automated coverage validates OpenPi's authentication bridge, not external OAuth or device-code services.
- `npm audit --omit=dev` retains one high-severity `brace-expansion@5.0.7` finding inside Pi 0.82.1's published shrinkwrap; pnpm's production audit has no findings.

## [0.2.4] - 2026-06-30

- ### Added

- **Homescreen delete button**: per-session trash icon in the session list. Confirms via in-app modal before moving the file to the OS trash. Keyboard shortcut: Delete or Backspace on a focused session row.
- **Homescreen session deletion IPC**: new DELETE_SESSION channel with archive-then-trash semantics for active .jsonl files and direct trash for already-archived sessions. Path-traversal guard, OS-trash recovery.
- **ConfirmDialog component**: small in-app alertdialog with backdrop blur, centered flex layout, danger button styled via --danger token. Reused for destructive actions across the app.

### Changed

- **Line comment format is stable**: always emits startLine/endLine, no more line="N" shortcut. LLM only has to handle one shape.
- **File tree no longer intercepts Cmd/Ctrl+C**: that keybinding was overriding browser text-selection copy on the panel. Right-click context menu Copy still works.
- **Tool-name shimmer rewritten**: the opacity-pulse heartbeat look is gone. Now a soft left-to-right text-shimmer sweep that matches the dot-grid pacing.

### Fixed

- **Homescreen text shimmer was invisible**: TopBar was reading session.isStreaming instead of conversationStreaming(), so the dot grid only rendered for the active local turn. Tool rows also had an inline style attribute that overrode the CSS class animation; removed.
- **Conversation pane was stripping <file_comment> tags**: DOMPurify in MarkdownContent was dropping the custom tags, so the LLM still got the line number via Pi SDK but the human could not see it in the user message bubble. Added the tags + attrs to the allow-list.
- **Workbench context showed virtual URLs as 'Viewing file'**: the filter checked visibleFileAbs (which is cwd + relPath) instead of the unmodified visibleFile, so openpi-diff://review always passed the local-path check. Filter now uses the unmodified input.
- **Empty <selected_code> in review comments**: the file content IPC was returning null for review file paths. The review view already has the full new/old content loaded; added it as a fallback in the fileContent accessor. Also wrapped handleLineSelected in .then() after ensureFileContent to fix the race where the draft was set before the file content was loaded.
- **Review FileCard no longer calls handleLineSelected before the file content is loaded**: was a race between the async IPC and the synchronous draft set. Now the call is chained via .then() in all three entry points (line select, line number click, hover comment select).

### Fixed

- **Task guard was letting through model-hallucinated `task_id`s from old sessions.** The model (grok-composer-2.5-fast) recycles a `task_id` it saw earlier in the conversation — e.g. `mqzhz574-b765` after that task was already cancelled. The old guard only stripped UUIDs and format-invalid ids; well-formed but already-terminal ids passed through, and pi-task tried to "resume" the old task. The new guard reads `.pi/task-session-history.json` and strips any well-formed `task_id` whose id is in the history with status `done` / `cancelled` / `timeout` / `failed` (the "model is recycling a hallucinated id" case). Only an id that is `running` (i.e. a legitimate resume) or not in the history is allowed through. Added 7 new tests (`tests/openpiTaskGuard.test.ts`: 15 total) pinning the contract for the cancellation case, the legitimate-resume case, and the no-history fail-open case.

- **Task rows were non-clickable for fresh task calls**: the model correctly omits `task_id` on fresh `task` calls (per the `task-tool` skill), so `TaskToolRow` was always reading an empty id from the tool args and disabling the trigger. Now `TaskToolRow` consults a layered resolver as the authoritative source for the pi-task short id, with the structured `details.task_id` as a fallback. The resolver checks:
  1. `TaskTracker.tasks[]` keyed by `card.toolCallId` (populated from the result's `details.task_id` after the call ends).
  2. `card.details.task_id` (the structured result field) — defensive backup for when pi-task does not emit `task_id` in the `tool_execution_end` event.
  3. `.pi/task-session-history.json` — pi-task writes this at task start with `{id, agentType, description, startedAt}`. We match by `agentType` + `description` + closest `startedAt` (within a 5-minute window). This works for both running (history is written on start) and completed tasks. New IPC `openpi:read-task-session-history` and `findTaskIdForToolCall` helper.
  Wired `resolveTaskIdForCard(card)` through the prop chain (`ConversationWorkspace` → `ConversationPane` → `Messages` → `ToolCardView` → `TaskToolRow`).

### Added

- **Sub-session navigation from `task` tool rows**: clicking a `task` tool row in the parent session now navigates to the sub-session that pi-task created, replacing the inline expand-the-widget pattern with OpenCode's first-class session tree metaphor.
  - `electron/services/piTaskArtifacts.ts` exports `resolveSubSessionPath(artifactsDir, taskId)` — returns the first `.jsonl` under `<artifactsDir>/sessions/<taskId>/`, or `null`.
  - New IPC `openpi:resolve-sub-session-path` (handler in `electron/session/ipc.ts`, preload binding `window.openpi.session.resolveSubSessionPath`).
  - `useOpenPiSession` gains `openSubSession(taskId)` and `popToParent()`, plus a `parentStack` signal and an `isSubSession` derived flag. Stack is cleared when the user opens a different session via the sidebar.
  - New `src/lib/subSessionNavigation.ts` with `isSubSessionPath` for renderer-side path detection.
  - `ConversationWorkspace` renders a breadcrumb with "Back to <parent name>" when the active session is a sub-session; the button is disabled (with a tooltip) when the parent stack is empty.
  - `TaskToolRow` is now a navigation affordance: no expand body, a 5×5 animated dot grid for running tasks, a status pill (`running` / `completed` / `failed`), a compact result preview line, and a `→` chevron that translates on hover. Falls back to a non-interactive status line when the task has no resolvable sub-session.
- `tests/piTaskSubSessionPath.test.ts` (8 cases): regex / path-traversal defense / missing dir / empty dir / multi-file disambiguation.
- `tests/isSubSessionPath.test.ts` (4 cases): path-marker detection.
- `tests/findTaskIdForToolCall.test.ts` (14 cases): readTaskSessionHistory happy / missing / malformed / non-string-id; findTaskIdForToolCall by agentType / by description / by both / closest time / outside time window / sparse entries.

- Bundled `task-tool` skill (`.pi/skills/task-tool/SKILL.md`) teaching the model the correct `task` tool rules, to prevent `Unknown task_id` errors caused by passing UUIDs or `task_id` on fresh tasks.
- `.pi/APPEND_SYSTEM.md` with strict, unmissable `task` tool rules appended to every Pi session's system prompt (researched from pi-task v0.2.0 source).
- `tests/piTaskContract.test.ts` — contract tests locking OpenPi's alignment with pi-task v0.2.0 behavior (id format, error string, fresh vs resume, background default).

### Added (previous)

- Pi-task workbench: watches `.pi/artifacts/TASKS.md` from `@heyhuynhgiabuu/pi-task` and shows running tasks in the tray; live `task` tool progress in the session UI.

### Fixed (this revision)

- **OpenPi task-tool guard** (`.pi/extensions/openpi-task-guard.ts`): a Pi extension that hooks the `tool_call` event and **strips invalid `task_id` / `conversation_id`** before the `task` tool runs. Fixes the systematic model hallucination of UUIDs as `task_id` on fresh calls (e.g. `565c63f9-6aa2-4d40-a59b-18cccb0ab1a5`, `e2086af5-058e-47be-a2f5-1e4f7145e07f`, etc.). Contract tests in `tests/openpiTaskGuard.test.ts`.

### Changed

- Delegation requires `pi install npm:@heyhuynhgiabuu/pi-task` for the `task` tool. OpenPi no longer registers built-in `Agent` / `get_subagent_result` / `steer_subagent` customTools on the sidecar.
- Phase 7 beta evidence is `npm test` / Vitest, not `docs/TEST_MATRIX.md`.

### Fixed

- Emit `session_shutdown` before `session.reload()` so pi-task stops background polling that holds a captured `ExtensionAPI` — fixes stale extension ctx errors after resource reload.

### Removed

- Built-in subagent host (`electron/subagent/`).
- Ask UI (`ask_user_question` modal/widget) and goal/harness v2 overlay (`syncBridge`, harness plan CSS, harness roadmap docs).

## [0.2.3] - 2026-06-19

- Usage dashboard with activity heatmap, model leaderboard, and provider market share.
- Daily stacked model chart with mouse tracking and hover day preview.
- Provider share chart with interactive dimming and shared active state.
- Chart-matching color swatches in model and provider cards.
- Stable rank-based color assignment from OpenCode palette.
- Renamed "Top models" tab to "Models", "By provider" to "Market share".
- Simplified KPI cards: removed streak, peak day, duplicate per-session rows.
- Removed weekly/cumulative heatmap modes; heatmap is daily-only with hover drawer.
- 90-day range now computes real per-session metrics (not fallback).
- Fixed model swatch color index offset between featured and rest cards.
- Fixed `Missing named parameter` error in `readModelUsageBetween`.
- Fixed activity drawer clipping by using viewport-relative positioning.

## [0.2.2] - 2026-06-20

- Unified slash-command registry modeled on opencode's `command.tsx` pattern. `/compact`, `/name`, `/session`, `/reload`, `/copy`, `/new`, `/resume`, `/model`, `/scoped-models`, `/thinking`, `/settings`, `/login`, `/logout` are now handled by OpenPi itself instead of being hidden or sent to the model as plain chat. TUI-only builtins that cannot run in a desktop environment are no longer shown in the picker.
- Default Trust Policy setting (`ask` / `always` / `never`) added to the Pi settings pane, backed by `SettingsManager.getDefaultProjectTrust() / setDefaultProjectTrust()`. Writes to `~/.pi/agent/settings.json`.
- OpenPi workspace trust and Pi project trust are now wired through the bridge extension. The bridge registers a `pi.on('project_trust', ...)` handler that defers to the OpenPi workspace-trust gate (mirrored to `~/.pi/agent/.openpi-workspace-trust.json`). `ctx.isProjectTrusted()` now reflects the OpenPi UI state for all extensions, and falling back to `defaultProjectTrust` is honored when the file is missing.
- Package install/remove/update on the sidecar now runs with `--ignore-scripts` (Pi 0.75.4 supply-chain hardening).
- Bump bundled Pi from 0.79.6 to 0.79.7. Brings Pi 0.79.7's automatic theme mode, edit diff helpers, Vercel AI Gateway attribution, global `httpProxy`, Warp terminal image detection, and the in-place regression fixes from 0.79.5–0.79.7.
- The "Install" button on the Pi update section now reinstalls the bundled `@earendil-works/pi-coding-agent@<latest>` in OpenPi's own `node_modules/` via the package manager OpenPi was installed with, then prompts to restart OpenPi. The previous `pi update --self` path failed for OpenPi users with *"This installation is not managed by a global npm install."* because Pi is bundled in OpenPi's own `node_modules/`, not installed as a global `pi` CLI.
- Fix a SolidJS reactivity bug in the Customize modal's Pi Settings Pane: `FieldControl` captured the initial `props.value` into plain consts that never updated, so every field except the most-recently-set one rendered blank. The boolean toggle's onClick was also sending the stale initial value instead of the current state. (PR #4)
- Move the "Default Trust Policy" select to the Pi Settings Pane (where it loads and saves through the same `~/.pi/agent/settings.json` path as every other Pi setting) and remove the "Hide Customizations Panel" toggle that gated access to the very modal that hosts the toggle.
- `/name` without an argument now pre-fills the composer with `/name ` instead of showing a system alert dialog, matching Pi TUI's slash-command UX.
- `/resume` opens the homescreen overlay (the natural place to browse and resume sessions) rather than the command palette or a broken direct-open.

## [0.2.1] - 2026-06-17

- Surface Pi extension slash commands in the composer picker, including commands registered by extensions such as observational memory, pi-hermes-memory, and pi-pretty.
- Execute slash commands through Pi native prompt path so extension commands run as commands instead of being sent to the model as normal prompts.
- Bind OpenPi sidecar extension UI context and render `ctx.ui.notify()` output in the conversation as extension response cards.
- Preserve extension-registered model providers when refreshing model configuration.
- Bump `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` to `~0.79.6`.
- Refresh the demo screenshot and refine conversation/picker surfaces, including transparent wrapping code blocks.

## [0.2.0] - 2026-06-16

### Added

- **Homescreen workbench layout** — replaced the old sidebar-first workspace with a homescreen, persistent right panel, wider welcome surface, and cleaner topbar session chrome. (f60dcc0, 751a9bb, a484529)
- **Git history in the preview surface** — added a Changes-panel graph button that opens Git history as a center preview tab with normal tab activation/close behavior. (ab92bbf)
- **Git changes workbench** — added a right-panel Git file tree, per-change-type coloring, diff preview flow, full-height changes body, persistent commit area, and Stage All / Unstage All bulk action behavior. (8de6dab, ab92bbf)
- **Artifact TODO surfacing** — renders subagent artifact `TODO.md` files in the file widget, hides completed todo files, and keeps one active running todo file visible. (3a8bf41, 027fc28, d9d3acf)
- **Tool-call name shimmer** — added a subtle text-only shimmer for visible tool call names while an agent run is active, with a slower 2.4s production pace and no visible config panel. (0f0121d, ba71265, 9d9f121, 627cb20)
- **File preview find controls** — added Cmd/Ctrl+F find bar support with wrap controls, plus a preview-toolbar search icon near the Vim toggle. (5bc9478, 21f3002)
- **Conversation context and tool polish** — added context usage popover stats, model/duration message metadata, and cleaner tool row rendering. (bd06f4c, bb715f7, d088561)
- **New provider display names** — Ant Ling, NVIDIA NIM, and Together AI are now visible by name in the model picker. New SDK models appear automatically through `ModelRegistry`. (d93aefd)
- **Headless Codex device-code login** — wired the required `onDeviceCode` OAuth callback through the typed provider login event channel. (d93aefd)

### Changed

- **Pi coding agent SDK** — bumped `@earendil-works/pi-coding-agent` from `^0.74.0` to `~0.79.3`, including project-trust hardening, public `extensionRunner`, public `session.dispose()`, newer Anthropic/OpenAI models, MiniMax-M3, and additional providers. (d93aefd, 902675d)
- **Node minimum** — pinned `engines.node` to `>=22.19.0 <23` to match Pi 0.75.0's floor. CI workflows use Node 22.19.0. (d93aefd)
- **Subagent/tooling surface** — replaced stale Anthropic task-tool references with the OpenPi subagent/file-tracker path and removed the deleted goal/harness extension surface. (2dff5d6, a91eb32, 265fa3c, 7b0076d, cbd98c3, 8666613)
- **File tree styling** — moved to grayscale-at-rest file icons, color on hover, git status badges, cleaner indentation, and refined context-menu/keybinding behavior. (e937605, d976576, f3ab8e7, c63c885, 2090d51, 64f6011, fc326f8, 24059b0, 5f42503)
- **Workbench chrome** — refined right-panel tabs, file tabs, preview toolbar/find bar borders, model toggles, homescreen icon, and main preview/diff backgrounds. (879377e, d599706, 01c753e, a484529)

### Fixed

- Emit `session_shutdown` before `session.reload()` so pi-task (and other extensions) stop background timers that use a captured `ExtensionAPI` — fixes stale extension ctx errors after `/reload` or resource reload.

- **File preview saves** — saving from CodeMirror now refreshes file-tree and Git-status observers so OpenPi surfaces update after edits. (21f3002)
- **Markdown task lists** — TODO-style checklists (`- [ ]` / `- [x]`) now render as checkboxes in OpenPi markdown surfaces, including generated `TODO.md` files. (bf2624f)
- **Tool shimmer lifecycle** — tool names now shimmer for the full active agent run instead of flickering per individual tool card, and stop when the agent ends. (6c0d9ac, 9d9f121)
- **Release workflow setup** — corrected `setup-node` indentation and the release job's Node 22.19.0 pin so CI and release jobs use the intended runtime. (88a0d36)
- **Private-API poke in sidecar teardown** — sidecar shutdown now uses Pi 0.79.3's public `session.extensionRunner` getter and a valid shutdown reason. (d93aefd)
- **File tree actions** — replaced prompt-based rename UI with Kobalte context menu actions and fixed preview filename sync after rename. (e937605, e462ac19)
- **Panel resizing and first-try UI feedback** — fixed file panel drag-resize sign and addressed the first review batch of workbench UI feedback. (bfaa14c, e6120f9)
- **Conversation thinking display** — removed thinking-block chrome, wired the hide-thinking setting, and kept the thinking icon animation visible. (2002c5d, cee0bd2)

## [0.1.19] - 2026-05-27

### Fixed

- **Terminal pane startup** — toggling the terminal panel (Cmd+J) now auto-creates a terminal tab instead of showing an empty panel. Fixed PTY race condition where early shell output was dropped and missing error feedback on spawn failure. Prevented repeated PTY spawns caused by SolidJS remounting on shell integration cwd updates. (8d5cbd5)
- **Workspace thread count** — clicking a workspace in the sidebar now refreshes the thread index before listing, so other workspaces no longer show stale or missing thread counts. Scoped stale-session cleanup to the refreshed workspace to prevent deleting other workspaces' indexed sessions. (65cc36b)
- **Customize General tab** — fixed sound effect selections not persisting by closing the picker on document mousedown only for clicks outside the picker. Reset scroll position when switching Customize tabs so content no longer starts scrolled to the previous tab's offset. Added missing CSS for the Installation subsection (subheading, action button group, update status). Removed non-null assertions from update status display. (ed118b4)
- **Code block copy** — copying code blocks no longer includes rendered line numbers in the clipboard; line-number elements are stripped before writing. (94e6f0c)

## [0.1.18] - 2026-05-22

### Added

- **Sticky plan dock** — persistent bottom widget for `update_plan` with auto-hide on completion, expand/collapse toggle, active step spinner animation. Pi TUI version uses `belowEditor` placement with animated spinner frames. (dd45fa1, 8a0b1bb)
- **CodeMirror search performance** — file preview search now passes the editor document (`Text`) directly instead of creating `Text.of(text.split('\n'))` on every keystroke, eliminating the 1–2s delay on large files like `index.css`. (859f3a8)

### Changed

- **refactor: massive module splitting across the codebase** — every file over 500 LOC was split into focused sub-modules:
  - `App.tsx` reduced from 1,332 to 518 LOC by extracting 5 hooks (`useAppFileManager`, `useAppKeybindings`, `useAppArchive`, `useAppPrefs`, `useWorkbenchLayout`) and 4 workbench components (`ConversationWorkspace`, `GitSidePanel`, `AppOverlays`, `WorkbenchSidebar`).
  - `ConnectProviderModal.tsx` reduced from 1,108 to 270 LOC (6 extracted modules).
  - `GeneralPane.tsx` reduced from 861 to 129 LOC (5 extracted modules).
  - `GitPanel.tsx` reduced from 857 to 294 LOC (8 extracted modules + hook).
  - `SettingsPane.tsx` reduced from 760 to 181 LOC (extracted `settingsSections.ts`).
  - `FileSearchModal.tsx` reduced from 534 to 311 LOC (extracted `FileHitsList`, `TextResultsList`).
  - `Messages.tsx` reduced from 555 to 298 LOC (extracted `SystemMessage`, `UsageRow`, `MessageActions`, `UserMessage`).
  - `ToolCardView.tsx` reduced from 883 to 60 LOC (10 extracted tool row components).
  - `PackagesPane.tsx` reduced from 587 to 310 LOC (3 extracted modules).
  - Provider modal: extracted `BuiltInProviderRow`, `CustomProviderRow`, `CustomProviderFormView`, `ProviderListView`, `SubscriptionProviderRow`, `providerActions`, `providerLoginEvents`.
  - `Composer.tsx`: 18 helper modules extracted.
  - `useOpenPiSession.ts`: 5 hooks extracted (`useExtensionTrackers`, `useAgentRunMetrics`, `useSessionIndex`, `useSessionHistory`, `useRemoteSessionSync`).

### Fixed

- **Plan dock completion** — plan dock now auto-hides in both OpenPi and Pi TUI when all steps are completed. (8a0b1bb)
- **Plan dock visual polish** — active border changed from blue to white, header icon removed per user preference. (cee9aee)

## [0.1.17] - 2026-05-19

### Added

- **Goal and plan feedback loop** — added durable goal/plan sync for OpenPi, a structured `clear_goal` tool, clearer `update_plan` output for Pi TUI, and explicit guidance separating ephemeral plans from durable `pi-tasks`. (173c823, caa39ec)
- **Terminal polish** — added shell integration for zsh/bash cwd markers, true-color env, WebGL rendering, Ghostty-like styling, Nerd Font fallback, cwd-aware terminal tab labels, rename flow, and exit indicators. (00e86e0)
- **File editor upgrades** — migrated preview editing to CodeMirror 6 with language support for TS/JS, Rust, Python, HTML/CSS, JSON, and Markdown; added working word wrap, Vim mode, search highlighting/autoscroll, and a persisted theme selector for GitHub, Tokyo Night, Nord, Atom One, Aura, Xcode, and Copilot-like themes. (820d2c0, 8d6b4ac, ac37a66)
- **Workbench file controls** — added file/folder delete from the file tree with main-owned trash confirmation, Git/file tree refresh, and automatic closing of deleted previews. (c8f7e3c)
- **Harness and IPC coverage** — expanded IPC, PTY, session index, and harness lint coverage. (e5c420a)

### Changed

- **Workbench surfaces** — polished file preview search behavior, file tree scrolling, plan tool cards, Git/file surfaces, composer metadata, and release update metadata. (c8f7e3c, 3dda132)
- **Stories navigation** — removed the bottom-bar Stories entry point while keeping story docs available in the repository. (caa39ec)
- **Roadmap and architecture docs** — documented Phase 7 Agent Workbench Quality and Terax architecture lessons. (fdf1258, b7462eb)

### Fixed

- **OpenPi bridge detection** — fixed `workerPid` getter and `OPENPI_BRIDGE_APP` sync bridge detection. (452e200)
- **Composer TPS display** — summed per-message durations and moved TPS display into the Composer. (ae258b2)
- **Release automation** — pinned `action-gh-release` with explicit token handling and fail-on-unmatched-assets behavior. (21b4186)

## [0.1.16] - 2026-05-18

### Added

- **Session Map panel** — interactive tree view of the Pi session tree with branch navigation, fork points, compaction summaries, label badges, and click-to-scroll. Redesigned as a Session Map with compact inspector density: inline summary header, hidden zero-metric cards, single-line normal entries, important-only metadata, smaller markers/rails, lighter solo active branch styling. Auto-refreshes when agent finishes a turn. (8fafe7c, 6269ecb)
- **Agent-aware Git workflow** — agent-changed files IPC emits file paths on agent end. Clickable agent banner in GitPanel with animated Kobalte tooltip showing changed file paths (status-colored, monospace font) with 300ms open delay and TooltipArrow. Filtered review view for agent-only files. AI commit message generation uses agent turn context when available. (8baeeef)
- **SVG commit graph** — colored lane dots (8-cycle colors) with vertical, diagonal, and horizontal connection lines replacing raw ASCII `<pre>` output. 14px column widths, 28px row height. (b18c6c1)
- **Ref badge labels** — branch, remote, tag, and HEAD badges parsed from `%D` refs format with distinct color-coded styling. (b18c6c1)
- **Commit diff viewer integration** — clicking a changed file in commit details opens the commit-version diff in the side-by-side DiffViewer via new `GET_COMMIT_DIFF` IPC. (b18c6c1)
- **Open on GitHub** — button in commit details when remote origin is detected as github.com (supports HTTPS and SSH remotes). (b18c6c1)
- **Branch picker enhancements** — inline create-branch input with duplicate checking. Stash apply, pop, and drop action buttons with color-coded hover states. (b18c6c1)
- **Inline AskWidget tray** — compose area inlined in the main panel instead of opening as a separate modal. (5bd0734)

### Changed

- **Session Map density** — compact inspector mode is now the default layout, reducing visual noise for long single-branch sessions. (6269ecb)
- **Code block line numbers** — always shown by default; removed the line-number toggle button. (2fddc7e)
- **User messages rendered as markdown** — user messages now render through the markdown pipeline for consistent formatting. (3a8cf74)

### Fixed

- **Sidecar session lifecycle** — `session_shutdown` emitted before `session.dispose()` so extensions can clean up timers and ctx references, preventing stale-ctx crashes on session replacement or reload. (69fc393)
- **Line number regex** — full `<span class="line">` tag consumed to prevent stray `>` characters in rendered code blocks. (00ba1aa)

## [0.1.15] - 2026-05-17

### Added

- **Conversation polish** — live token counter during streaming (`generating ~X tok`), code block line numbers (toggle via `Ln` button), streaming cursor that works after any element type, subtle fade-in for new message groups, responsive image rendering.
- **File editor improvements** — format-on-save toggle (Biome formats after each save, content updates to formatted version), word wrap toggle (pre-wrap/break-word), `Cmd+Shift+F` opens find-with-replace (VS Code convention).
- **Terminal tabs polish** — double-click tab label to rename inline, green/gray dot indicator for running/exited process, exited tabs dimmed.
- **Extensions UI** — each extension card now has an enable/disable toggle switch (role="switch", aria-checked), preferences persisted to `~/.pi/agent/openpi-extension-preferences.json`, reload button in the extensions toolbar.
- **Onboarding flow** — first-run detection via `GET_FIRST_RUN` IPC (checks for existing sessions), enhanced welcome screen with 3-step getting-started guide, links to Pi repo and OpenPi source.
- **Goal status indicator** — persistent banner in the composer header when `/goal` is active, showing the objective text and running/idle step badge, dismissible.
- **Story browser** — sidebar panel listing all `docs/stories/` entries with status badges (planned/in_progress/implemented/changed/retired), search via `listDirectory` IPC.
- **Harness lint pre-commit hook** — `scripts/harness-lint.sh` checks for missing harness docs, test matrix gaps, and legacy migration state before commits.
- **Pi subagent and task tool support** — tool card rendering for `Agent`, `TaskCreate`, `TaskExecute` with rich arg previews; tool labels for subagent, task, harness, and legacy tools.

### Changed

- **Harness v2 tools** — `/goal` controller replaced `/specs` as the public command, powered by 7 v2 harness tools (`harness_status`, `harness_intake`, `harness_init`, `harness_lint`, `story_create`, `decision_record`, `test_matrix_update`). Legacy `spec_*` adapters removed from the extension; tool card rendering in the UI preserved for old transcripts.
- **Extension code quality** — split monolithic `index.ts` (984 lines) into `index.ts` (entry + tool registrations), `harness-tools.ts` (execute implementations), and `templates.ts` (doc template strings). Deleted `specs-core.ts` (422 lines of legacy adapter helpers).
- **Product docs** — full `docs/` directory with `HARNESS.md`, `FEATURE_INTAKE.md`, `TEST_MATRIX.md`, 3 ADRs, 6 story packets, and templates.
- **Harness lint warning** — the pre-commit check now also verifies test matrix evidence columns and optional harness directories.

### Fixed

- **Welcome screen alignment** — removed `max-width: 460px` from `.welcome-onboarding` so the "Getting started" section aligns flush-left with the main header.
- **OpenPi repo URL** — corrected from `github.com/huynhgiabuu/openpi` to `github.com/heyhuynhgiabuu/openpi`.
- **Cmd+Shift+F conflict** — assigned to open find-with-replace (matching VS Code/Zed) instead of format; format remains button-only in the editor toolbar.
- **!important in onboarding CSS** — replaced with specific selector `.welcome-onboarding .welcome-onboarding-intro`.

## [0.1.14] - 2026-05-16

### Added

- **Delivery mode keybindings** — `Alt+↑` activates interrupt (steer) mode while the agent is running; `Alt+↓` activates follow-up (queue) mode. Both toggle: pressing the same key again resets back to normal prompt mode. Both actions are registered in the keybinding system as `steerMode` / `followupMode` and are remappable from the Keybindings pane.
- **Delivery mode reset button** — a `RotateCcw` icon button appears in the composer toolbar whenever a delivery mode is active, colour-tinted to match the active mode (amber = interrupt, blue = follow-up). Clicking it resets the delivery mode back to normal.
- **Rich compaction card** — compaction events now surface the full file context that Pi's TUI shows. After auto-compact, a collapsible "files" badge appears inline with the `Compacted from N tokens` pill. Expanding it shows `Modified` and `Read` file lists (pill-tagged with amber/neutral colours) extracted from the SDK `CompactionResult.details`. The `reason` field (`manual`/`threshold`/`overflow`) is also reflected in the card text (e.g. "Manually compacted from N tokens").

### Fixed

- **Add context file picker invisible** — `overflow: hidden` on `.composer-toolbar` and `.composer-toolbar-left` was clipping the absolutely-positioned `.ctx-picker` before it could extend above the toolbar. Changed both to `overflow: visible`; per-label text truncation (`.composer-tool-label`) is unaffected since it has its own `max-width`/`overflow: hidden`/`text-overflow: ellipsis`.

### Performance

- **Eliminated thinking-block flicker** — `buildSegments()` was returning new object references on every `thinking_delta` event, causing `<For>` to destroy and remount `ThinkingBlock` and `MarkdownContent` on every streaming token. The resulting `html()` reset to `''` produced a visible phase-1 plain-flash. Fixed with `createStore + reconcile({ key: 'id', merge: true })` in `AssistantMessageGroup`: segments matched by stable id are now updated in-place on the same store proxy, so `<For>` sees the same reference and keeps components alive.
- **Eliminated `AssistantMessageGroup` remounts** — `groupMessages()` was returning a brand-new `RenderItem[]` on every delta, causing `<For>` in `ConversationPane` to destroy and recreate every `AssistantMessageGroup`. Fixed with the same `createStore + reconcile` pattern at the conversation level: groups are matched by their stable id and updated in-place.
- **Lazy `applySessionEvent` copies** — removed the unconditional `const next = [...messages]` upfront spread. Each case now creates a local copy only when it actually modifies the array. Early-exit paths and the `default` case return the original reference unchanged, so downstream memos (`groupMessages`, `aggregateUsage`) skip recomputation for events that touch nothing.
- **`allText` deferred to copy-click** — the full-text string join across all assistant messages was running on every streaming delta but was only needed when the user clicks the copy button. Changed `MessageActions` to accept a `getText` thunk called only at click time.
- **`keybindingEntries` memoised** — `buildKeybindingEntries()` was rebuilt on every `keydown` event via a plain lambda. Changed to `createMemo` so the result map is rebuilt only when keybinding preferences actually change.
- **Removed no-op `contextPercentValue` memo** — `createMemo(() => contextPercent())` wrapping a plain signal adds an unnecessary reactive layer. Replaced with direct `contextPercent()` access.
- **Two-level Shiki/markdown render cache** — added a bounded LRU code-block cache (400 entries, shared across all `MarkdownContent` and `FilePreviewPane` instances) in `shiki.ts`, and a bounded LRU full-markdown HTML cache (150 entries) in `MarkdownContent`. When VList scrolls a completed message out of view and back, the final highlighted HTML is restored instantly from cache — no Phase-1 plain flash, no re-parse. The code-block cache also eliminates redundant Shiki grammar runs for repeated snippets across a long session. Both caches are keyed by theme so dark↔light switches naturally invalidate and re-render.
- **Idle animation GPU budget** — added `agent-streaming` class to `app-shell` during agent runs and used it to pause `.pulse` (typing dots) and `.bottom-bar-git-pulse` (git sync indicator) animations when the agent is idle. Infinite CSS animations promote elements to GPU compositor layers even when nothing visually changes; pausing them when not needed reduces GPU texture memory and compositor work.

 - 2026-05-16

OpenPi v0.1.13 focuses on the desktop workbench experience: persistent file preview tabs, a bottom utility bar, safer archived-session cleanup, smoother composer history recall, and more reliable markdown/code rendering.

### Added

- **Center file preview pane** — workspace files now open in the main workbench surface with tabs, editable line-numbered text, markdown/code preview, image preview, save support, find/replace, minimap, and file-line comment chips for agent context.
- **Bottom utility bar** — added a compact bottom bar for thread/workspace navigation, Git/file/terminal panel toggles, app update status, and live Git sync feedback.
- **Workspace pane** — added a workspace-focused left drawer showing recent project roots, active workspace state, session counts, and quick “new thread in workspace” actions.
- **Movable Git panel** — the source-control panel can be dragged to the left or right of the conversation pane, with its side persisted across launches.
- **Branch/stash picker overlay** — Git refs now open from the top bar as a floating picker for local branches, remote branches, and stashes.
- **Composer prompt history** — pressing ↑ in the composer recalls previous user prompts, with ↓ returning toward the saved draft.
- **Output history buffer** — startup, sidecar, update, and crash output emitted before the Output pane opens is now replayed when the pane mounts.

### Changed

- **Git layout** — split the Git file tree into its own file panel and streamlined the source-control panel around changes, history, commit composition, and sync actions.
- **Markdown rendering** — message markdown now uses a cached Shiki-backed parser, code-block copy buttons, table wrappers, language alias handling, and theme-aware syntax colors.
- **Shiki loading** — syntax highlighting uses bundled dark/light themes and the JavaScript regex engine to avoid CSP/WebAssembly startup failures.
- **File preview search controls** — replaced the show/hide replace, replace-next, and replace-all controls with clearer Lucide icons.
- **Sidebar filter menu** — anchored the filter/sort menu to the sidebar toolbar so it no longer clips off-screen.

### Fixed

- **Archived session deletion safety** — deleting archived sessions now requires confirmation, only accepts `.jsonl.archived` files under Pi’s sessions directory, validates symlinks with real paths, and moves files to the system Trash instead of permanently unlinking them.
- **Workspace image preview boundary** — `localfile://` image serving is constrained to regular files inside the active workspace, preventing renderer-originated previews from reading arbitrary local paths.
- **Markdown injection hardening** — code-block language labels and fallback code HTML are escaped, and rendered markdown is sanitized before insertion into the renderer.
- **Release lint gate** — reformatted changed files so `npm run lint` is clean before the version bump.

## [0.1.12] - 2026-05-15

OpenPi v0.1.12 fixes fork-from-message crashes, the GitHub Copilot device-code login flow, and a silent extension-loading failure that caused global Pi extensions (e.g. `copilot-provider.ts`) to be bypassed even when shown as Active. Also fixes slash prompt/skill expansion and refreshes icon assets.

### Fixed

- **Fork from message** — forking a conversation from a streamed assistant message no longer throws `Entry u-<timestamp> not found`. Streamed messages carry synthetic `u-`/`a-`-prefixed IDs; the sidecar now resolves these back to real 8-char hex entry IDs by matching timestamps against the Pi session tree before calling `createBranchedSession`.
- **GitHub Copilot device-code login** — the OAuth `auth` event (carrying the device verification URL and user code) was silently dropped when it fired while the modal was in the `prompting` phase (the enterprise-domain prompt precedes the device-code step). The `auth` handler now also accepts `phase === 'prompting'`, and the user code is extracted from the `instructions` string and shown with a copy button instead of as raw text.
- **Global extensions not loading when workspace is untrusted** — `additionalExtensionPaths` was passed `agentDir/extensions/` (the extensions folder itself). The Pi SDK treats that argument as a package root and looks for an `extensions/extensions/` subdirectory inside it; finding none, it falls back to adding the directory path as a file, which `jiti.import` then fails to load silently. The extension never registers its OAuth provider, so Pi falls back to built-in Copilot auth. Fixed by passing `agentDir` instead so the SDK correctly scans `agentDir/extensions/` for `.ts` files.
- **Slash prompt expansion** — selecting `/review` now sends exactly one leading slash, so Pi expands prompt templates from `.pi/prompts`, `~/.pi/agent/prompts`, settings, and packages instead of sending `//review` or plain text (`1baa166`).
- **Slash prompt context handling** — attached files, line comments, and loaded context are now combined after prompt-template expansion, so `/review` still applies the Markdown template when context is attached (`1baa166`).
- **Slash skill expansion** — `/skill:name` autocomplete and typed skill commands now use Pi's sidecar `DefaultResourceLoader` and expand before attached context is prepended, matching Pi SDK behavior (`1baa166`).

### Added

- **Task widget** — when a Pi session uses `pi-tasks`, a collapsible widget above the composer tracks live task state (pending → in-progress → completed) with subject, active form, and ✓/●/○ icons; clears automatically on new session.
- **Ask User Question modal** — when `pi-askuserquestion` poses structured questions, a floating modal above the composer renders radio/checkbox option rows, a free-text row, and N-of-M progress dots. Answers are forwarded via `steer()` while the agent is running or `followUp()` when idle, so responses reach Pi even when the extension self-disables in headless mode.
- **Subagent status widget** — when `pi-subagents` spawns background or foreground agents, a collapsible widget shows each agent's type, description, elapsed time, and status (running/queued/completed/failed) with a pulsing indicator for active agents.
- **Extension Active/Inactive status chips** — each extension card in the Customizations panel now shows an Active or Inactive chip. User-scope global extensions (`~/.pi/agent/extensions/`) are always Active; project-local extensions show Inactive with an inline trust banner when the workspace is not yet trusted.

### Changed

- **App icon refresh** — replaced packaged icon assets across macOS, Windows, Linux, and multi-size PNG outputs for the 0.1.12 beta.

## [0.1.11] - 2026-05-15

OpenPi v0.1.11 ships Phase 6: Trust, Policy, and Release Hardening — putting explicit security boundaries around Pi extensions, packages, file mutations, secrets, and release artifacts.

### Added

- **Workspace trust model** — new workspaces are untrusted by default; project-local extensions and packages are disabled until the user explicitly trusts the workspace (`a80e60c`). Trust state persisted in Electron-main–owned SQLite with an additive `trusted_at` column migration.
- **Resource provenance inventory** — every Extension, Skill, Prompt, Theme, and Package now shows path, scope (global/project/package), origin, risk level (`high`/`medium`/`low`), and last-modified timestamp in the Customizations panel (`f5d09cb`).
- **Extension/package enablement gates** — enabling project-local extensions displays a confirmation panel listing each extension path before trust is granted (`f328e4e`). Installing a Pi package shows a two-step confirmation with source, scope, and full-system-permissions warning before the install proceeds.
- **Protected path policy** — Electron main blocks or confirms writes to sensitive locations including `~/.ssh`, `~/.gnupg`, Pi AuthStorage, shell profiles, `.gitconfig`, `.git/objects`, and paths outside the trusted workspace (`f5d09cb`). Git stage and commit paths are validated before reaching `simple-git`.
- **High-risk mutation confirmations** — destructive shell commands (`rm -rf`, `git reset --hard`, `git clean`, force-push, rebase-abort, disk commands, `chmod 777`, `chown -R`) routed through Pi sidecar are intercepted and require Electron-main approval before forwarding (`c8a16b1`). Same gate applied to Git discard/revert, package install/remove, and workspace trust promotion.
- **Secret storage and redaction** — `electron/secretRedact.ts` redacts GitHub tokens, Anthropic/OpenAI API keys, AWS access keys, Bearer auth headers, and generic env-var assignments from logs, IPC output, and diagnostics bundles (`f5d09cb`).
- **Diagnostics export bundle** — General → Beta support diagnostics copies a redacted JSON bundle to clipboard with app/runtime/OS metadata, sidecar+session state, workspace trust, resource inventory, Git status, and SQLite file stats. Provider credentials owned by Pi AuthStorage are never read (`f328e4e`).
- **MCP capability clarification** — extension security note explicitly states that MCP server integration requires a Pi extension or package; Pi does not natively embed MCP (`297f279`).
- **SQLite durability hardening** — `PRAGMA synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=5000` applied on open; `wal_checkpoint(TRUNCATE)` on close; migration loop now covers all columns (`last_model`, `file_mtime`, `trusted_at`) so missing-column ALTER TABLE errors no longer crash cold starts (`f5d09cb`).
- **Release CI hardening** — per-platform artifact size verification (≥1MB), SHA-256 checksum merging into `checksums.txt`, macOS notarization conditional on `CSC_LINK` secret, Windows signing conditional on `WIN_CSC_LINK`, Homebrew tap post-update verification (`f5d09cb`).

### Changed

- Settings pane adds Model & Thinking, Compaction, Retry, Message Delivery, UI, Terminal, Shell, Sessions, and Resources sections driven by a declarative field schema — replaces the previous minimal form.
- `installPackage` / `removePackage` IPC handlers gate on Electron-main `confirmHighRiskMutation` dialog in addition to the renderer-side two-step confirmation.

### Fixed

- Cold-start SQLite crash when `last_model` or `file_mtime` columns were absent from an older DB.
- Trust state not invalidating cached Pi resource loader — cache key now includes `workspaceTrusted` so session restart after trust grant picks up extensions correctly.

## [0.1.10] - 2026-05-14

OpenPi v0.1.10 consolidates the CI hermetic fixes, packaged-app sidecar launch fix, Homebrew release automation, and Electron security upgrade.

### Added

- **Homebrew tap automation** — release publishing now updates `heyhuynhgiabuu/homebrew-openpi` automatically from the packaged arm64 DMG when `BREW_TAP_TOKEN` is configured (`1d7cab8`)

### Fixed

- **Packaged Pi sidecar launch crash** — packaged builds now force `utilityProcess.fork()` so the sidecar can load from Electron ASAR archives instead of crashing under standalone system `node` (`7ff4263`)
- **Electron security audit** — upgraded Electron from 37.x to 41.6.0 to resolve the high-severity advisories reported by `npm audit`, including AppleScript injection (`GHSA-5rqw-r77c-jp79`) and service-worker IPC spoofing (`GHSA-xj5x-m3f3-5x3h`), while staying on the latest native-addon-compatible stable line; `npm audit` now reports 0 vulnerabilities (`1a49f0b`)
- **Deprecated rebuild dependency** — removed unused `electron-rebuild@3.2.9` and replaced it with `@electron/rebuild@4.0.4`, eliminating transitive CVEs from outdated `tar`, `cacache`, and `node-gyp` versions (`1a49f0b`)
- **Native addon rebuild hook** — `npm ci` now runs `electron-rebuild -f -w better-sqlite3` so the development app starts with Electron's Node ABI instead of crashing on a host-Node build (`b7e4351`)
- **CI: npm lockfile sync** — regenerated `package-lock.json` with npm 10 peer/optional resolution so `npm ci` installs the Electron 41 and electron-builder 26 dependency graph cleanly on GitHub Actions (`d7dc5d5`)
- **Release workflow Homebrew guard** — moved the optional `BREW_TAP_TOKEN` check through job env so GitHub Actions no longer rejects the workflow before jobs are created (`ad13f54`)
- **CI: bare remote default branch** — `git init --bare` on ubuntu-latest defaults to `master`; tests now pass `-b main` explicitly so the bare remote's HEAD matches the branch we push (`19d670a`)
- **CI: hermetic git identity** — pin `GIT_AUTHOR_*` / `GIT_COMMITTER_*` env vars in the git integration test file so runners with no global git identity don't fail commits (`6558204`)

## [0.1.9] - 2026-05-14

OpenPi v0.1.9 ships Phase 5 Git workflow, merge conflict resolution UI, and two critical bug fixes for slash commands and skill injection.

### Added

- **Git: enriched status** — upstream tracking, detached HEAD detection, conflict chip, in-progress operation (merge/rebase/cherry-pick), stash count in panel header (`12354bb`)
- **Git: remote sync menu** — fetch, pull, pull-rebase, push with confirmation gates; icon-only sync button (`7885eee`)
- **Git: branch and stash picker** — search-first; dirty-worktree guard blocks unsafe checkout (`4858694`)
- **Git: history graph tab** — `git log --graph` ASCII lane rendering, commit search, selected commit details pane with per-file `+N/-N` stats (`70c3134`, `86312a4`, `ce4dc18`)
- **Git: side-by-side diff viewer** — replaced custom unified renderer with `@pierre/diffs` `FileDiff`; `containerWrapper` mount path so shadow DOM split layout applies correctly (`e4d69f0`)
- **Git: agent-aware commit workflow** — `AGENT_CHANGED_FILES` event fires after `agent_end` when uncommitted changes exist; dismissible banner in Changes tab; ✨ sparkle button generates conventional-commit messages via local heuristics (`e4d69f0`)
- **Git: Zed-style commit composer** — dark composer box, segmented Commit Staged / options / push control; amend and signoff toggles wired through `git commit --amend/--signoff` in Electron main (`e4d69f0`)
- **Git: file save in viewer** — `WRITE_FILE` IPC (path-traversal validated, main-owned); Save button + `⌘S`; dirty/saved/error status badges in file viewer toolbar (`e4d69f0`)
- **Git: merge conflict resolution** — `ConflictResolverModal` using `@pierre/diffs` `UnresolvedFile`; conflicted files grouped under a Conflicts section (red heading) above Staged/Changes; accept current/incoming/both buttons; saves resolved content via `WRITE_FILE` and refreshes git status (`e4d69f0`)
- **Customizations: Pi package management** — install and remove Pi packages from the Packages pane (`27eadd1`)

### Fixed

- **Slash command / prompt template activation** — selecting from the `/` picker stripped the leading slash so `session.prompt()` received `review` instead of `/review`; the Pi SDK's `expandPromptTemplates` guard (`text.startsWith("/")`) skipped expansion entirely; restored `/${cmd.name}` prefix (`5b49015`)
- **Skill injection format** — chip-based skill context sent raw frontmatter and omitted the `location` attribute and `References are relative to …` note; now matches Pi SDK `_expandSkillCommand()` output exactly so relative script paths in skills resolve correctly (`b21a8a3`)
- **Compaction token wording** — copy now correctly shows `tokensBefore` context size rather than implying freed tokens (`1faf5a1`)
- **Native module ABI** — `better-sqlite3` and other native modules rebuilt against Electron's Node.js ABI via `electron-rebuild`; fixes packaged app crash on startup (`b7e4351`)
- **Pi SDK process isolation** — Pi SDK now runs in an isolated Node child process via the sidecar to avoid Electron renderer conflicts (`c390c9b`)

### Changed

- Sync and search buttons in Git panel header are icon-only for a cleaner toolbar (`dc622bc`)

## [0.1.8] - 2026-05-14

OpenPi v0.1.8 adds Homebrew cask distribution and makes the update chip point users toward Homebrew upgrades.

### Added

- **Homebrew cask distribution** — OpenPi can now be installed and upgraded from the `heyhuynhgiabuu/openpi` Homebrew tap with `brew install --cask openpi` and `brew upgrade --cask openpi`.

### Changed

- **Update chip behavior** — The in-app update chip now copies the Homebrew upgrade command instead of opening the GitHub release page, reducing manual download/install noise for beta users.

## [0.1.7] - 2026-05-14

OpenPi v0.1.7 fixes packaged-app fff native loading from ASAR/unpacked paths.

### Fixed

- **Packaged fff native loading** — Packaged macOS builds now import `@ff-labs/fff-node` from `app.asar.unpacked` so its `libfff_c.dylib` path resolves to a real file instead of the virtual `app.asar` archive path. `FileFinder.create()` is also guarded so native loader failures always fall back to filesystem search instead of surfacing as empty picker results.
- **fff cwd contract** — fff IPC now requires an explicit absolute workspace cwd from the renderer and no longer silently falls back to mutable Electron main session state.

## [0.1.6] - 2026-05-13

OpenPi v0.1.6 fixes fff-backed file search across workspace switches and hardens beta release publishing.

### Fixed

- **fff workspace targeting** — File search, content search, command palette file search, plus-button context picker, and inline `@` file mentions now pass the renderer's active workspace cwd through IPC instead of relying on Electron main's mutable session state. This prevents searches from running against a stale or wrong cwd while the visible UI is on another workspace.
- **fff empty-query and grep fallback** — Empty file searches now fall back to filesystem listing when native fff returns no items, and content grep has a bounded filesystem fallback when native fff is unavailable or returns no matches.

### Changed

- **Native fff packaging** — The `@ff-labs`, `ffi-rs`, and `@yuuang` native packages are explicitly unpacked from ASAR so their platform dylibs/binaries can be loaded reliably in packaged Electron builds.
- **Release artifact actions** — Beta release artifact upload/download steps use current GitHub action major versions to avoid Node 20 runtime deprecation warnings on future release runs.
- **Latest release visibility** — Beta release publishing uses normal GitHub Releases instead of prereleases so OpenPi's existing `/releases/latest` update check can see newly published versions.

## [0.1.5] - 2026-05-13

OpenPi v0.1.5 fixes the packaged-app file mention fallback path and hardens release automation so GitHub Releases always publish current changelog content.

### Fixed

- **File mention fallback after native fff import failure** — The fff host no longer imports `@ff-labs/fff-node` at module load time. If the native package fails to import in a packaged app, OpenPi now still loads the host module and uses filesystem fallback search instead of returning no file mention results.
- **GitHub release notes source** — The beta release workflow now extracts release bodies from the matching `CHANGELOG.md` version section, preventing stale `RELEASE_NOTES.md` content from being published to new GitHub Releases.
- **CI action runtime warnings** — CI and beta release workflows use current GitHub action major versions to avoid Node 20 deprecation warnings on GitHub-hosted runners.

### Changed

- **Release helper safeguards** — `scripts/release.mjs` now requires explicit release notes and refuses to generate placeholder-only changelog entries.

## [0.1.4] - 2026-05-13

OpenPi v0.1.4 hardens the file attachment picker, fixes workspace startup scoping, and documents stricter release-note requirements.

### Fixed

- **File mention picker reliability** — `@` file attachments now wait briefly for fff's cold-start scan and fall back to a bounded filesystem search if the native fff package is unavailable, quarantined, or temporarily returns no matches. This keeps queries like `@AG` finding `AGENTS.md` instead of showing a permanent "No files match" state.
- **Workspace startup scope** — startup restore and the workspace rail now use only workspaces explicitly opened in OpenPi. Historical Pi session directories discovered during indexing no longer pollute the rail or cause OpenPi to auto-restore the wrong workspace.
- **Ignore generated artifacts correctly** — `.gitignore` now uses standalone comments instead of inline comments after patterns, so generated `out/` and `release/` directories are actually ignored by Git.

### Changed

- **Release discipline** — Project rules now require every release to inspect commits since the previous tag and replace automation-generated placeholder changelog entries with concrete user-facing notes before tagging.

## [0.1.3] - 2026-05-13

OpenPi v0.1.3 improves update visibility, CI reliability, file attachments, Git/workspace synchronization, and beta documentation.

### Added

- **App self-update check** — OpenPi now checks GitHub Releases on cold start and exposes a sidebar update chip when a newer version is available. Unsigned beta builds open the release page in the browser instead of attempting an in-app auto-install.
- **What's New modal** — Added a sidebar changelog button that reads bundled `CHANGELOG.md` from app resources and renders release notes inside OpenPi.

### Fixed

- **Git panel workspace switching** — Git status polling and file-tree watching now restart on every `session_ready` event, so the persistent Git panel follows the active workspace instead of showing stale data from a previous workspace.
- **Initial `@` file picker failure** — Removed stale fff initialization tracking that could permanently return `[]` after a failed native `FileFinder.create()` attempt.
- **CI test environment** — Added a deterministic in-memory `localStorage` stub for Vitest and removed the undeclared optional `@testing-library/jest-dom` setup import, restoring clean `npm ci && npm test` behavior on GitHub Actions.
- **CI workflow compatibility** — Updated CI to use valid GitHub Actions versions, run verification with verbose test output, and compile on macOS, Linux, and Windows after verification passes.
- **Release version correction** — Deleted the accidental `v0.1.4` tag and restored the intended `v0.1.3` release line.

### Changed

- **Public wording** — Removed misleading "native" wording from docs and product text; OpenPi is described accurately as an Electron desktop workbench.
- **Release packaging** — Bundled `CHANGELOG.md` via `electron-builder` `extraResources` so packaged apps can show release notes offline.

## [0.1.2] - 2026-05-13

OpenPi v0.1.2 enables Pi package extensions in sessions and makes package-loading failures non-fatal.

### Fixed

- **Pi packages can load session extensions** — Removed the `noExtensions: true` resource-loader setting so user-configured Pi packages such as `@heyhuynhgiabuu/pi-diff`, `@heyhuynhgiabuu/pi-pretty`, and `@heyhuynhgiabuu/pi-search` can register their tools and extensions in OpenPi sessions.
- **Non-fatal package reload failures** — Wrapped Pi resource-loader reload paths so one failing package no longer crashes session startup.

## [0.1.1] - 2026-05-13

# OpenPi v0.1.1

Patch release with two bug fixes since v0.1.0.

## Fixes

- **npm ENOENT on Finder/Dock launch** — OpenPi now enriches `PATH` from the user's login shell before starting the Pi SDK, so packages configured with Pi (npm-backed Skills, Prompts, or Extensions) resolve correctly whether the app is launched from a terminal or directly from macOS Finder/Dock. Previously launching from Finder/Dock would log `Failed to run npm root -g: spawnSync npm ENOENT`.
- **Customizations modal sidebar** — Removed the broken logo image from the brand block at the bottom of the Customizations nav rail; only the app name and version label are shown.

## What is OpenPi?

OpenPi is a desktop workbench for the [Pi coding agent](https://github.com/earendil-works/pi). It wraps Pi's session tree, streaming conversation, extensions, skills, and customizations in an Electron + SolidJS UI.

OpenPi depends on `@earendil-works/pi-coding-agent` and intentionally does not reimplement Pi's session tree, compaction, queue semantics, tool execution, extensions, or provider behavior.

## Beta caveats

- macOS notarization and Windows code signing are not configured yet; expect OS trust warnings on downloaded installers.
- Permission gates, workspace trust hardening, and keychain-backed secrets are roadmap items before broad stable distribution.
- This beta is for early testers comfortable running local developer tools.

## [0.1.0] - 2026-05-13

Initial public beta for early testers.

- Added Electron + SolidJS desktop workbench for Pi sessions, workspace navigation, model selection, conversation streaming, and tool cards.
- Added OpenCode-style command palette (`Shift+Cmd+P`) for commands, files, and sessions.
- Added Customizations modal for Pi Extensions, Skills, Prompts, Themes, Packages, models, notifications, keybindings, updates, and app info.
- Added persistent Git/source-control panel with file tree, file search, diff viewer, and file viewer.
- Added bottom terminal/output panel backed by Electron main and `node-pty`.
- Added OpenPi app branding, runtime version metadata, icon packaging, CI, and tag-triggered beta builds.

## [0.2.2] - 2026-06-18

- Unified slash-command registry modeled on opencode's `command.tsx` pattern. `/compact`, `/name`, `/session`, `/reload`, `/copy`, `/new`, `/resume`, `/model`, `/scoped-models`, `/thinking`, `/settings`, `/login`, `/logout` are now handled by OpenPi itself instead of being hidden or sent to the model as plain chat. TUI-only built-ins that cannot run in a desktop environment are no longer shown in the picker.
- Default Trust Policy setting (`ask` / `always` / `never`) added to the Pi settings pane, backed by `SettingsManager.getDefaultProjectTrust() / setDefaultProjectTrust()`. Writes to `~/.pi/agent/settings.json`.
- OpenPi workspace trust and Pi project trust are now wired through the bridge extension. The bridge registers a `pi.on('project_trust', ...)` handler that defers to the OpenPi workspace-trust gate (mirrored to `~/.pi/agent/.openpi-workspace-trust.json`). `ctx.isProjectTrusted()` now reflects the OpenPi UI state for all extensions, and falling back to `defaultProjectTrust` is honored when the file is missing.
- Package install/remove/update on the sidecar now runs with `--ignore-scripts` (Pi 0.75.4 supply-chain hardening).
- Bump bundled Pi from 0.79.6 to 0.79.7. Brings Pi 0.79.7's automatic theme mode, edit diff helpers, Vercel AI Gateway attribution, global `httpProxy`, Warp terminal image detection, and the in-place regression fixes from 0.79.5–0.79.7.
- The "Install" button on the Pi update section now reinstalls the bundled `@earendil-works/pi-coding-agent@<latest>` in OpenPi's own `node_modules/` via the package manager OpenPi was installed with, then prompts to restart OpenPi. The previous `pi update --self` path failed for OpenPi users with *"This installation is not managed by a global npm install."* because Pi is bundled in OpenPi's own `node_modules/`, not installed as a global `pi` CLI.
- Fix a SolidJS reactivity bug in the Customize modal's Pi Settings Pane: `FieldControl` captured the initial `props.value` into plain consts that never updated, so every field except the most-recently-set one rendered blank. The boolean toggle's onClick was also sending the stale initial value instead of the current state. (PR #4)
- Move the "Default Trust Policy" select to the Pi Settings Pane (where it loads and saves through the same `~/.pi/agent/settings.json` path as every other Pi setting) and remove the "Hide Customizations Panel" toggle that gated access to the very modal that hosts the toggle.
- `/name` without an argument now pre-fills the composer with `/name ` instead of showing a system alert dialog, matching Pi TUI's slash-command UX.
- `/resume` opens the homescreen overlay (the natural place to browse and resume sessions) rather than the command palette or a broken direct-open.

