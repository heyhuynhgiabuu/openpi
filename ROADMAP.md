# Coca Roadmap

Coca (formerly OpenPi) is a **Zero-Electron headless daemon + web workbench** for the [Pi coding agent](https://pi.dev), running natively on **`@earendil-works/pi-durable`** and **`@earendil-works/pi-env`** directly in Node (`daemon/` + `server/`) — **not** a second agent runtime, **not** a VS Code / Warp clone, **not** a “Codex app replacement” installer.

**Direction update (2026-12-23, `v0.12.0`):** Coca completed the Zero-Electron transition — removing 100% of Electron dependencies, legacy `pwa/`, and embedded browser views, moving `electron/` → `server/`, rebranding CLI/service/dataDir/UI to Coca (`~/.coca`, `com.coca.daemon`, `coca-daemon.service`), and adopting `cloudflared` + Cloudflare Access as the primary private remote access path (no VPN/Tailscale assumption).

**North star UI:** workspace-grouped session sidebar (token/cost, timestamps) + conversation (model selector, steer/follow-up/abort, tool cards) + customizations (extensions, skills, prompts, themes, packages) + command palette (`⇧⌘P`) + persistent Git panel + split diff viewer + bottom terminal/output.

---

## Philosophy (Pi + OpenPi)

These anchors come from Pi’s design and [Mario Zechner’s writing](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/) (minimal harness, inspectability, extensions) and [slowing down for quality](https://mariozechner.at/posts/2026-03-25-thoughts-on-slowing-the-fuck-down/) (human as bottleneck, review before trust). Pi moved to [Earendil](https://earendil.com) in 2026; the **MIT core stays forkable** — OpenPi builds **on top**, same pattern as other products powered by Pi.

| Principle | Pi / Earendil | OpenPi |
|---|---|---|
| **Minimal agent** | ~4 tools, small system prompt, **YOLO by default**; no built-in plan mode, todos, permission gates, or sub-agents (MCP/codemode/tool-search are built-in extensions since 0.99) | **Do not reimplement** any of it in the SDK layer; use Pi extensions + user `AGENTS.md` |
| **Inspectability** | Clean JSONL session tree; see context and tool I/O | Session sidebar, tool cards, token/cost, diagnostics export |
| **Human agency** | Steer, follow-up, abort; user owns review | Diff review before apply (Phase 7), Git as human gate, optional desktop policy rails |
| **Extensions** | Behavior ships as user/project extensions and packages | Customizations UI + trust; never silent install |
| **Sustainability** | MIT core; commercial tiers may appear separately on pi.dev | Depend on **tier-1 SDK only**; track upstream `earendil-works/pi` |

**Coca product bets (not Pi core):** built-in subagent tools, first-party `coca.*` / legacy `openpi.*` durable extensions (`openpi.web` SSRF-pinned `web_fetch` + opt-in BYOK `web_search` in `docs/decisions/2026-12-20-web-tools.md`, `coca.artifact` persisted sandboxed HTML artifacts in `docs/decisions/2026-12-24-sandboxed-artifacts.md`, and `coca.search` SQLite FTS5 session search & recall in `docs/decisions/2026-12-24-session-fts-search.md`), and host-owned protected paths / high-risk shell prompts are **workbench and workflow opinions**. Prefer moving new agent semantics into **extensions** over growing a senpi-style builtin pile in the host.

**Explicit non-pursuits:** Kun-style custom runtime; requirement-first SDD wizards; influencer “extension stack” presets as product identity; senpi/OMO-style permission/todo/dynamic-prompt forks inside OpenPi; agent armies and velocity features that skip human review.

---

## Current Status (beta) — v0.13.0

**v0.13.0 highlights (2026-12-24, PRs `#517`–`#524`):**
- **Security hardening (`#517`):** MCP stdio OS sandboxing (blocking untrusted project `sandbox` fields, writable cache defaults, tmp/cache ownership checks), `executeBash` env scrubbing, Linux fail-closed sandbox, Cloudflare Access `sub` claim handling, and dead extensions trust hash removal.
- **Sandboxed artifacts (`#518`), subagents v2 (`#519`), FTS5 search (`#521`) & file attachments (`#522`):** `coca.artifact` persisted opaque-origin HTML iframes (`connect-src 'none'`, nonce-bound state persistence, plan-mode block), subagents `context: 'fork'` + structured JSON Schema output validation, `coca.search` SQLite FTS5 session search wired into Command Palette (`⇧⌘P`) with fork lineage, and universal per-conversation file attachments (streaming staging, `Path=/api/files/` cookie auth, O(N) HTML/SVG/UTF-8 sniffing, remote SSH rejection).
- **Opt-in macOS `strictHomeReads` & secret proxy RFC (`#520`):** `policy.sandbox_strict_home_reads` (`server/services/macosSandboxStrictHome.ts`, default `false`) denies personal folder/PIM/browser/sensitive `~/.config` reads while keeping dev toolchains; Part B TLS-MITM secret proxy is RFC/docs-only (`docs/decisions/2026-12-24-macos-sandbox-and-secret-proxy.md`).
- **Pre-`v0.13.0` Web stabilization & Chromium E2E gate (`#524`, issue `#523`):** typed `permissions.getPolicyPreferences` / `permissions.setPolicyPreference` RPC, Web-mode policy toggles with concurrency/rollback hardening and read-only rules drawer gating, capability-gated dead Web-mode stubs (`canCreateWorktree`, `canRunInlineShell`, `canRevealFile`), `AGENTS.md` `coca.* (and legacy openpi.*)` wording sync, and `tests/e2e/v013Surfaces.spec.ts` + `tests/e2e/daemonWebUi.spec.ts` (`expected >= 2`).

**v0.12.0 highlights (2026-12-23, PRs `#444`–`#508`):**
- **Coca Zero-Electron transition (`#486`, `#492`, `#494`, `#497`, `#498`, `#500`, `#502`, `#504`, `#506`):** removed `openpi.browser` / `WebContentsView` (`#486`); wired core resources/side question/MCP CRUD/provider OAuth (`#492`), async MCP OAuth (`#494`), SSH targets RPC and sandboxed HTML preview (`#497`), and Cloudflare Access RS256 verification + `devices` RPC + CLI data-dir auto-detect (`#498`); removed 100% of Electron dependencies and legacy `pwa/` (`#500`); moved `electron/` → `server/` (`#502`); added `coca` CLI + OS service manager + `backup`/`restore` + non-destructive `coca migrate` (`~/.openpi-daemon` → `~/.coca`) (`#504`); added SVG favicon, Web App Manifest (`crossorigin="use-credentials"`), `CocaLogo`, and synced `manifest-src 'self'` CSP (`#506`).
- **Pre-`v0.12.0` stabilization (`#508`):** fixed browser unbound `fetch` receiver (`Illegal invocation` on PTY/uploads/SSE), macOS `launchctl bootout`→`bootstrap` reload race, opaque RGB PNG icons for iOS/PWA, release scripts, `Welcome.tsx` copy, `.welcome-logo-stage` padding, and `docs/guides/cloudflare-access.md` (`coca`, `~/.coca`, `--protocol http2`).

**v0.11.1 highlights (2026-12-20, PRs `#434`–`#440`):**
- **Stabilization (`#434`):** completed `--no-color` Git coverage (`getGitCommitDiff` + conflict numstat query), `detectPatchFileLifecycle`, unresolved conflict reconciliation, `splitRawPatch` combined-patch guard, `isThemeApplied()`/`--shiki-*` cleanup, dead `gitCommitMessage` + `no-unused-vars` cleanups, Windows `itWithGitTimeout`, and `ResizeHandle` keyboard a11y.
- **Mobile PWA `ask_question` bridge (`#436`):** fail-closed remote `ask_question` answering with `controlEnabled`-gated custom `Other` text, keyed SolidJS `<For>` focus/IME preservation, and `deviceId` audit logs.
- **`ResizeHandle` ARIA bounds & CSS-cap parity (`#438`):** `aria-valuenow`/`aria-valuemin`/`aria-valuemax` on both splitters matched to `shell.css` caps via `computePreviewMaxWidth` + `usePreviewContainerBounds`, `usePreviewTabState` extraction, and finite-guarded floor/ceiling resizing.
- **Real Electron Mobile PWA + Git/Review E2E CI gate & hardening (`#440`):** CI-pinned `tests/e2e/remotePwaAndGitReview.spec.ts` + witness, dual-SSE `unauthorized` revocation race fix (`pwa/LiveView.tsx` + `pwa/main.tsx`), and fail-closed `OPENPI_REMOTE_HOST` loopback validation in `resolveRemoteBind()`.

**v0.11.0 highlights (2026-12-20, PRs `#425`–`#431`):**
- **First-party `openpi.web` durable extension (`#425`):** zero-config SSRF-pinned `web_fetch` + opt-in `safeStorage`-encrypted BYOK `web_search` with real Linux `dbus`/`gnome-keyring` Playwright E2E CI gate (`tests/e2e/webTools.spec.ts` + witness).
- **Settings design-system polish, OAuth browser linking & hardening (`#427`):** canonical `WebToolsSection` / `RemoteSection` UI, external RFC 8252 OAuth browser linking with `OpenPi/<version>` User-Agent fix for Anthropic 429s, `package.json#pi.extensions` discovery, and Windows CI teardown hardening.
- **Conversation tool group worklog & tool rows redesign (`#429`):** single-level `TurnWorklog` summaries capped at 2 priority clauses + duration + failed pill, dedicated `SearchToolRow` / `WebToolRow` / `ToolCopyButton` components, credential-redacted URL formatting, and expandable partial output.
- **Output contrast, luminous text shimmer & docked confirm gate (`#431`):** calibrated dark/strong-contrast tokens (`tokens.css` + `appearancePalette.ts`), live markdown code/link selectors, theme-derived leaf-only specular shimmer respecting reduced-motion & forced-colors, `LiveActivityRow` deduplication with polite `<output class="sr-only">` status, non-modal `<ConfirmGateDock>` above the composer with centered-modal `.ask-overlay` cascade fix, `ConfirmGateMessage` overflow review cue, and streamlined `ConfirmGateActions`.

**v0.10.0 highlights (2026-12-17 – 2026-12-19, PRs `#386`–`#422`):**
- **Durable abort & remote footer (`#386`):** abort archived/deleted session tasks, clear zombie UI gates, and show honest remote sandbox footer state.
- **Tools & MCP Manager, OAuth & Proxy (`#388`, `#390`, `#392`, `#394`):** global MCP server manager (`+ Add server`, enable/disable, exposure, remove) rebuilt with the OpenPi design system, desktop HTTP MCP OAuth sign-in/out, and OS/corporate HTTP(S) proxy settings.
- **Orchestrator Mode, Subagent Routing & Unified Picker (`#396`, `#400`, `#402`, `#404`):** Antigravity-aligned Orchestrator mode (`enter_plan_mode` / `exit_plan_mode` handoff, direct passthrough on identical slots, mid-execution user `steer` hand-back), per-preset subagent model routing, unified Composer model/thinking picker, Fork v2 (`Forked from` lineage banner), and Side Question composer parity.
- **Electron 45, zero `@ff-labs/fff-node` & Local UX (`#398`, `#406`, `#408`, `#410`, `#412`, `#414`):** Electron 45 async `safeStorage` + quiet dev `autoUpdater`, full removal of `@ff-labs/fff-node`/`ffi-rs` replaced by async `pi-env listFiles` + `fs.promises` workspace grep, High-ROI UX polish batch (`Cmd+1..9` tabs, Settings deep-links, Markdown image cap, Browser controls, live OSC terminal titles, Reveal in Finder, `CodePreview` C comment), Terminal Selection → Composer (`⌘L` / `"Add to chat"`), Since-Last-Seen Changes in `ReviewPane`, first-party `openpi.ask` (`ask_question` durable tool + docked above-composer Question Card UI, `docs/decisions/2026-12-18-ask-question.md`), SQLite `PRAGMA quick_check(1)` + quarantine + `ENOSPC`/`SQLITE_FULL` dialogs, non-mutating missing-model fallback, and `tests/e2e/orchestratorAndSurfaces.spec.ts` CI gate.
- **Phase 2C opt-in HTTP/CONNECT egress proxy & macOS Seatbelt network lock (`#416`, `docs/decisions/2026-12-18-egress-proxy-network-sandbox.md`):** opt-in `policy.sandbox_network_egress` toggle (enforced in all modes including `YOLO`), authenticated loopback HTTP/CONNECT proxy with full IANA IPv4/IPv6 SSRF guard + DNS pinning + corporate HTTP proxy chaining, macOS Seatbelt `remote tcp4 "localhost:<port>"` lock, curated dev-registry allowlist, and `network_host` Allow/Deny rules UI.
- **Phase 2B Linux `bwrap` filesystem sandbox (`#418`, `docs/decisions/2026-12-18-linux-bwrap-sandbox.md`):** OS-level Linux filesystem confinement in `SandboxedExecutionEnv` via trusted-path `bubblewrap` (`bwrap`), real startup probe with honest `Inactive` degradation when unavailable/AppArmor-blocked, 4-phase shallowest-first mount ordering, canonical symlink-safe masking of secrets/`.git`/`userData`/`/run/user/$UID`/container sockets, and real Ubuntu 24.04 kernel `bwrap` CI verification.
- **Settings Screen Redesign & pre-`v0.10.0` stabilization (`#420`, `#422`):** compact 4-group / 11-tab Settings modal with Search settings, expanded Appearance customizations & `Advanced Settings`, floating Overview card defaulting closed with explicit `×` / `Escape` dismiss, high-contrast `Context window` popover, composer `/name ` slash prefill preservation, `FloatingChatInput` `queueMode` + `justSentPrompt` cleanup, and Ubuntu `bubblewrap` installation in `.github/workflows/release.yml`.

**v0.9.0 highlights (2026-12-15 – 2026-12-17, PRs `#342`–`#382`):**
- **Shell navigation & diagnostics (`#349`–`#352`):** permanent `AppRail`, primary `TopBarSessionTabs` with pinned `Home`, `SessionSubHeader` context bar, and copyable diagnostics report.
- **Pi `1.10.0` runtime & durable gates (`#354`):** lockstep upgrade to `@earendil-works/*@1.10.0`, `pi-images` replacing Photon (`createNodePiImages` + `createFitImagesExtension`), per-server MCP namespaces with `pending: true` non-blocking startup, `pi-env` `openFileSearch`, skill-index-only system prompt, durable `parkAtGate` UI approvals surviving app restart, background subagent `SubmissionSettled` parent wakeup, and `durable://` remote API support.
- **Permission Modes Phase 1 & Phase 2A (`#356`, `#380`, `docs/decisions/2026-12-15-permission-modes.md`):** honest `Strict` / `Scoped` / `YOLO` modes with locked hard secret/`.git`/`userData` invariants, SQLite `permission_rules` store, Composer `<PermissionPicker />`, Settings → General → Permissions rules drawer, and macOS Seatbelt filesystem `SandboxedExecutionEnv` (`sandbox-exec`) with fail-closed startup probe.
- **Security & harness efficiency hardening (`#358`, `#360`, `#362`):** hardened browser navigation, MCP isolation, workspace trust manifest, local bash/PTY env scrubbing, subagent attribution & out-of-band compartmentalization, prompt & `MEMORY.md` heading-index diet, lifetime efficiency stats with subagent rollup, fail-fast `serverLike` bash guard with 300s default timeout, safe `codemode` sibling `preapply_review` wakeup, and real Playwright E2E CI gate.
- **Subagents UX, Review reactivity, queued messages & tech-debt (`#366`–`#382`):** Antigravity-aligned subagent inspector/tabs/inline gate & `StepsCard`, Review tab reactivity fix, editable/withdrawable queued messages (`Submission.abort`), lazy-init `fffHost` only on `FFF_GREP`, and 0 handwritten production files over 300 LOC.
- **Restart-gate orphan fix & real E2E CI gate (`#362`):** rehydrated pending gates automatically open/admit authorized sessions (and owning roots for subagents, preserving Invariant #4) and sync `sessions` rows on background settle; automated Linux Playwright E2E gate (`tests/e2e/permissionsAndRestart.spec.ts` + witness) verifies `<PermissionPicker />`, Settings Rules Drawer → SQLite, `parkAtGate` across real `app.close()` + relaunch, `AppRail`/`TopBarSessionTabs`, and Browser localhost routing with zero live API keys.

**v0.8.0 additions on `main` (2026-12-14):** persistent sessions sidebar + local Notifications inbox (activity dots, Needs attention, View/Archive controls), sandboxed in-app Browser tab with `openpi.browser` agent control, element picker, console errors, screenshot capture and localhost link routing, end-to-end composer image attachments, and redesigned SSH Remote Workspaces + streamlined Welcome screen.

**ADE workbench milestones shipped on `main` (2026-12-10, PRs `#174`, `#176`, `#178`, `#180`):**
- Preview-first ADE File Reader (`CodePreview.tsx`, Shiki + rendered Markdown, hover line comments, lazy CM6 on Raw/Edit), Conversation narrative (`TurnWorklog`, sticky `TurnDiffPill`, inline markdown pills), Unified Right Surface (`Overview` + `+` `NewTabLauncher` + `SubagentInspectorTab`), hardened Git worktrees (named `openpi/<shortId>` branches, SQLite `session_worktrees`, TopBar/Homescreen UI wiring), and `/btw` Side Question pure context Q&A — gated by `tests/e2e/adeSurfaces.spec.ts` in CI.

**Durable-native architecture shipped (2026-12-09):** All 4 stages of `docs/decisions/2026-12-08-durable-native-architecture.md` and Direction 2 slices are merged on `main`:
- **Zero legacy SDK / sidecar:** `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-agent-core`, and `better-sqlite3` are completely removed (`tests/durableConfinement.test.ts` permanently gates both `package.json` and `package-lock.json`).
- **Single Node-host `MultiDurableHarness`:** hosted directly in `server/pi/durable/` on `@earendil-works/pi-durable@1.10.0` + `@earendil-works/pi-ai` + `@earendil-works/pi-schema` + `@earendil-works/pi-codemode` + `@earendil-works/pi-mcp` + `@earendil-works/pi-env@1.10.0`, backed by unified `openpi.sqlite` via `node:sqlite` (`@earendil-works/chord/sqlite/node`).
- **Direction 2 & Phase 9.2–9.3 slices shipped on `main`:** Durable Session Map & Trajectory (`/map` over `durable://`), Native Subagents UI (`SubagentRegistryDoc` watch + safe Invariant #4 child inspection + `STOP_SUBAGENT`), Phase 9.1–9.3 SSH Remote Workspaces (`@earendil-works/pi-env` + `remote_targets` + notarization-safe `.gz` daemons + `WorkspaceEnvDoc` + explicit TOFU `SshWorkspaceModal` + integrated SSH remote terminal + read-only remote FileTree & Git inspection), and authenticated Web/remote HTTP+SSE+WS workbench (`server/remote/` + `daemon/webUi.ts`).

Done so far:
- Zero-Electron Node daemon (`daemon/` + `server/`) with Zod-backed HTTP/RPC/SSE/WS contracts, render-only SolidJS web UI, and host-owned authority for filesystem, PTY, Git, and app metadata.
- SolidJS workbench UI with session sidebar, workspace rail, conversation pane, model controls, steering/follow-up queues, command palette, customizations modal, terminal/output panel (multi-tab), Git panel, file tree/search, file viewer, split diff viewer, and unified Review tab.
- Session/workspace read model in SQLite, last-workspace restore, session search/sort/group controls, pinned/archive flows, and new-session hero metadata (workspace path, Git branch, last modified).
- Customizations inventory for Extensions, Skills, Prompts, Themes, Packages, Settings, General preferences, and Keybindings; command palette (`⇧⌘P`).
- **Conversation polish**: live token counter, code line numbers, streaming cursor fix, entry animation, responsive images, and composer line-comment context chips.
- **File editor improvements**: CodeMirror 6 editor, format-on-save (Biome), word wrap toggle, FORMAT_FILE IPC, find-with-replace.
- **Extensions UI**: enable/disable toggle per extension, preference persistence, reload button.
- **Terminal tabs**: renameable tabs, add/close/switch, process exit indicators.
- **Harness lint pre-commit hook** and full docs/ product documentation directory.
- Runtime OpenPi branding: app name/version from Electron main, shared metadata, OpenPi icon set.
- CI/CD baseline: PR/main verification, tag-triggered beta release across macOS/Windows/Linux.
- **Shipped-path verification (v0.2.14)**: an end-to-end test boots the real bundled sidecar, loads a fixture extension through the real resource loader, and asserts the full event order; CI runs smoke/e2e on every push across all four platforms. v0.2.14 was the first release cut with CI green on every OS before tagging.
- **Session export + trajectory ledger (v0.2.14)**: `/export-session` writes a checksummed bundle (exact session JSONL copy, referenced pi-task sub-sessions, manifest); the session map gains a Tree/Trajectory toggle with per-entry timing/token/cost rows.
- **Extension diagnostics (v0.2.14)**: extension load failures and resource conflicts surface as conversation error cards instead of silent tool/command loss; protected-path confirmation now also guards rename-to, copy-to, and format on protected paths.
- **Pi-task delegation UI**: task-history polling and sub-session navigation for `@heyhuynhgiabuu/pi-task` (`task-session-history.json`, `task-sessions.json`, `artifacts/tasks/sessions/`). No built-in `Agent` customTools on the sidecar — delegation is the pi-task package.
- **Custom agent discovery**: the composer's `@mention` suggestions come from the effective pi-task catalog — pi-task's own discovery over bundled agents + `~/.pi/agent/agents/*.md` + `<workspace>/.pi/agents/*.md` (precedence: bundled < user < project), with provenance and read-only badges. Authority stays in pi-task; OpenPi only displays what the `task` tool could run.
- **Subagent widget**: live status tray with Bot icon, elapsed timer, expandable detail panel (ID/status/turns/tools/4K result preview), background completion notification banner. Status bugfixes: onToolEnd no longer overwrites background status; clearFinished preserves background agents.
- **@mention autocomplete**: `@` in composer shows subagents + files with section headers, Bot icon in accent box, capital-case display, keyboard navigation across combined list. Agent chip replaces raw text; `@name` prepended invisibly on send.
- **Agent prompt tuning**: tool description tells Pi to delegate on `@agent_name` patterns. All 5 agent prompts have explicit subagent identity headers. Structured termination contract (Result/Verification/Summary/Blockers) enforced via buildPrompt.

**Phase 6 (trust & policy):** ✅ slices 1–9 shipped (workspace trust, provenance, extension/package gates, protected paths, high-risk mutation confirms, secrets/redaction, diagnostics export, SQLite hardening). Slice 10 (app signing/notarization) applied to legacy `electron-builder` packaging; `v0.12.0` ships SHA-256 checksummed `.tar.gz` archives instead.

Still beta-blocking:
- CI lint/typecheck/tests and Chromium E2E (`daemonWebUi.spec.ts` + `v013Surfaces.spec.ts`) must stay green.

Test posture is solid: `2,714 passed | 1 skipped` tests (Linux `bwrap` kernel suite runs on Ubuntu CI) across `500 passed | 1 skipped` files plus `npm run smoke:daemon` and Chromium Playwright E2E (`tests/e2e/daemonWebUi.spec.ts` + `tests/e2e/v013Surfaces.spec.ts`, `scripts/assertDaemonWebUiE2eRan.mjs` enforcing `expected >= 2`) run in CI on every push; current open items are tracked in `STATUS.md`.

---

## Architecture

```
┌──────────────────────────────────────────────────┐
│ SolidJS Web Workbench (`src/`, render-only)      │
│  sessions sidebar · conversation · customizations│
│  command palette · terminal · diff panel · settings│
│  xterm.js · Solid signals/memos · Zod            │
└──────────────────┬───────────────────────────────┘
                   │ HTTP / SSE / WebSocket (`server/remote/`)
                   │ (optionally behind `cloudflared` + CF Access)
┌──────────────────▼───────────────────────────────┐
│ Node Headless Host (`daemon/` + `server/`)       │
│  `coca` CLI · `launchd`/`systemd` · `daemon.lock`│
│  MultiDurableHarness (`server/pi/durable/`)      │
│  @lydell/node-pty PTY · Git read/stage/commit    │
│  unified openpi.sqlite (node:sqlite) · policy    │
└──────────────────────────────────────────────────┘
```

**Key authority split:**
- **Renderer (`src/`)**: render state, collect intent. No Node access, no secrets, no Pi imports. Served over HTTP by `daemon/webUi.ts`.
- **Node host (`daemon/` + `server/`)**: HTTP/SSE/WS routing, `coca` CLI lifecycle, `MultiDurableHarness` (`server/pi/durable/`), PTY, Git read/stage/commit, unified `openpi.sqlite`, AES-256-GCM encrypted credentials (`COCA_KEY_FILE` / `COCA_MASTER_KEY`, fallback `OPENPI_*`), permission gates & OS sandboxes.
- **Remote execution (Phase 9.1–9.3)**: SSH remote workspaces delegate tool execution, remote terminal (`openTerminal`), read-only file tree (`listFiles`), and read-only Git inspection (`status`/`diff`/`branch`) via `@earendil-works/pi-env` while `Harness`, SQLite, and credentials stay on the Coca host.

---

## Stack

| Layer | Choice |
|---|---|
| Host runtime | Node `>=22.19.0 <25` (`daemon/` + `server/` + `coca` CLI) |
| Remote access | `cloudflared` + Cloudflare Access + custom domain (optional) |
| Renderer | SolidJS + TypeScript + Vite (served by `daemon/webUi.ts`) |
| Styling | Tailwind CSS + Kobalte/Radix-style primitives + Lucide Icons |
| State | Solid signals/memos plus daemon RPC/SSE read models |
| Validation | Zod at every HTTP/RPC/JSON boundary |
| Terminal | xterm.js + `@lydell/node-pty` over `WS /api/pty/ws` |
| Editor | Preview-first Shiki/Markdown reader + lazy CodeMirror 6 (Raw/Edit) |
| Diff | @pierre/diffs (replaceable renderer only) |
| Pi integration | `@earendil-works/pi-durable@1.10.0` `MultiDurableHarness` (`server/pi/durable/`), `@earendil-works/pi-ai`, `@earendil-works/pi-schema`, `@earendil-works/pi-codemode`, `@earendil-works/pi-mcp`, `@earendil-works/pi-env@1.10.0`, `@earendil-works/chord@1.10.0` |
| Persistence | Unified `openpi.sqlite` via `node:sqlite` (`@earendil-works/chord/sqlite/node`, zero `better-sqlite3`) |
| Secrets | AES-256-GCM encrypted store (`COCA_KEY_FILE` / `COCA_MASTER_KEY`, fallback `OPENPI_*`) |
| Packaging | OS-qualified `coca-<version>-<target>.tar.gz` tarballs via GitHub Actions |

---

## Reference Study — Terax AI

Source: [`crynta/terax-ai`](https://github.com/crynta/terax-ai), reviewed at commit `4f5dbe452ae193f0aa152f421b8dccd2a322f11a`.

What is worth learning:
- **Feature-module architecture:** Terax groups major workbench surfaces under `src/modules/` (`ai`, `editor`, `explorer`, `terminal`, `preview`, `source-control`, `git-history`, `tabs`, `settings`). OpenPi should keep using feature slices for large surfaces instead of growing a monolithic app component.
- **Native authority boundary:** Terax registers PTY, filesystem, search, Git, shell, secrets, networking, and workspace authorization as native commands in `src-tauri/src/lib.rs`. OpenPi's equivalent remains Electron main + typed preload IPC; renderer stays intent-only.
- **Workbench surfaces stay alive:** Terax keeps terminals/editors/previews/diffs mounted and hides inactive panes so long-running state keeps streaming. OpenPi should apply the same rule to terminal tabs, diff/file preview surfaces, and agent conversation state.
- **Capability-tiered agent approvals:** Terax auto-runs read-only tools behind secret-path guards, while mutating tools require explicit approval and edits require prior `read_file`. OpenPi should express this at the Electron-main permission gate, not inside the renderer.
- **Scoped read-only subagents:** Terax's subagents are role-based and tool-whitelisted. OpenPi should treat Pi subagents/task widgets as first-class UI, with read-only defaults and explicit escalation for mutation-capable work.
- **Pragmatic package ideas:** Terax validates CodeMirror 6 as the editor base and uses optional editor add-ons (`@codemirror/merge`, `@codemirror/lint`, `@replit/codemirror-vim`, multiple `@uiw` themes), xterm.js add-ons, OS keychain storage, and explicit workspace authorization. Adopt only where they support OpenPi's Pi-first product boundary.

Roadmap implications:
- Add a documented privileged-command registry for Electron main/preload IPC, with each command classified as read, write, shell, Git, secret, or extension/package mutation.
- Keep long-lived workbench surfaces mounted when switching center surfaces or tabs; hide instead of remounting when preserving streaming/process state matters.
- Add read-before-edit and protected-path enforcement to any OpenPi-owned mutation flow, including Git hunk application, file saves, terminal shell actions, and future Pi resource generators.
- Represent agent-proposed edits as reviewable diff cards/tabs before apply, rather than burying patch intent inside generic tool output.
- Consider a later editor-enhancement slice for CM6 merge/lint/Vim/theme-pack support; do not let this turn OpenPi into a full IDE.

---

## Pi Integration Reality (`@earendil-works/pi-durable@1.10.0`)

These facts govern OpenPi's durable-native runtime (all legacy `@earendil-works/pi-coding-agent` / `pi-tui` / sidecar code was removed in Phase 8.4). Do not guess or approximate.

### Durable runtime (`server/` + `daemon/`)
- **Lockstep-versioned core:** `@earendil-works/pi-durable@1.10.0`, `pi-ai`, `pi-env`, `pi-codemode`, `pi-mcp`, `pi-schema`, and `chord` are pinned together. Imports of `pi-durable` and `pi-env` are confined to `server/pi/durable/`.
- **Model:** Single Node-host `MultiDurableHarness` over unified `openpi.sqlite` (`node:sqlite` via `@earendil-works/chord/sqlite/node`) → durable `Conversation`s of immutable `Entry`s, atomic `commit()`, typed `Document`s (`pi.agent`, `pi.live`, `pi.inbox`, `pi.usage`, `openpi.ui_gates.pending`, `openpi.policy.conversation`, `openpi.policy.turn`), crash-resumable `Task`s, and `parkAtGate` (`{ sleep: { signals } }`) approvals that survive daemon restart.
- **Built-in extensions & surfaces:** `CodingTools` (`read`/`write`/`edit`/`bash` with dual `COCA_*`/`OPENPI_*` env scrubbing, quiet SSH defaults, 300s default timeout, fail-fast `serverLike` guard), `pi-images` (`createNodePiImages` + `createFitImagesExtension`), QuickJS codemode (`@earendil-works/pi-durable/codemode`), per-server MCP namespaces with `pending: true` non-blocking startup, `pi-env` `openFileSearch`, forks, compaction, subagents (`openpi.subagents` with out-of-band compartmentalization), and `openpi.web` (`docs/decisions/2026-12-20-web-tools.md`: zero-config SSRF-pinned `web_fetch` + opt-in AES-256-GCM encrypted BYOK `web_search`).
- **Viewer & remote substrate:** `OpenPiConversationView` + `@earendil-works/chord/delta` patches stream live conversation updates from the headless daemon to paired browsers over HTTP + SSE.
- **Coca-owned host layers:** Pure-FS customization discovery (skills/prompts/themes/`AGENTS.md`/`MEMORY.md`), `.pi/mcp.json` workspace trust guards, `SafeStorageCredentialStore` backed by AES-256-GCM `CredentialCipher` (`COCA_KEY_FILE` / `COCA_MASTER_KEY`, fallback `OPENPI_*`) + `models.json` custom providers, out-of-band permission modes (`Strict`/`Scoped`/`YOLO`) & `permission_rules` in SQLite, and one-time JSONL v3 import + Web session export (`GET /api/files/export/:id`).

### Session format (JSONL v3 import / `/export-session`)
- Imported from `~/.pi/agent/sessions/<path-slug>_<name>.jsonl` once (originals never rewritten) and exported checksummed via `/export-session`.
- Each line: `SessionEntry` with `type`, `id` (8-char hex), `parentId`, `timestamp` (`session`, `message`, `model_change`, `thinking_level_change`, `compaction`, `branch_summary`, `usage`, `custom`, `custom_message`, `label`, `session_info`, `context_edit`). Unknown kinds parse as opaque entries.

### Message queue semantics
- `steer` — delivered after current tool calls complete, before next LLM call
- `followUp` — delivered only when agent fully stops
- `abort` — cancels current run and prunes stale gates

### What Pi does NOT have built-in
Pi has no built-in: sub-agents, permission gates, plan mode, background bash — all buildable via extensions. MCP, codemode, and tool-search are built-in extensions; surface them through `@earendil-works/pi-durable` / `@earendil-works/pi-*` rather than reimplementing.

### Customizations (Pi's real names)
| OpenPi UI label | Pi concept | Discovery path |
|---|---|---|
| Extensions | Extensions (TypeScript modules) | `~/.pi/agent/extensions/`, `.pi/extensions/` |
| Skills | Skills (SKILL.md markdown) | `~/.pi/agent/skills/`, `.pi/skills/` |
| Prompts | Prompt Templates (.md files) | `~/.pi/agent/prompts/`, `.pi/prompts/` |
| Themes | Themes | `~/.pi/agent/themes/`, `.pi/themes/` |
| Packages | Pi Packages (npm/git) | `settings.json` packages array |

### Extension security
Extensions are TypeScript modules that run with **full system permissions**. Treat them like executable code — show provenance, require workspace trust, never silently install third-party packages.

### Session stats
Lifetime turns, tool calls, token input/output/cacheRead/cacheWrite, cost, contextUsage, and subagent usage rollups are computed directly from durable storage and surfaced in the composer badge and session sidebar.

---

## Product Principles

1. **Sessions are trees, not flat chats.** Visualize `parentId`, branches, compactions, labels, model changes (Pi’s native model).
2. **Renderer renders; main decides.** IPC, Git, PTY, optional policy rails, secrets, SQLite — in main; **agent loop stays in Pi SDK**.
3. **Human bottleneck by design.** Steer, follow-up, abort; review diffs and commits; slow down beats unchecked agent velocity.
4. **Inspect everything surfaced to the model.** Tool cards, token/cost, session export, diagnostics — no hidden harness injection in the UI layer.
5. **Customizations are first-class.** Extensions, skills, prompts, themes, packages — discover, trust, enable; Pi examples (e.g. permission gate) are **user choice**, not OpenPi’s default identity.
6. **Local-first.** Offline-capable; no required cloud sync.
7. **Extensions are executable.** Provenance before enablement; never silent install.
8. **Terminal ≠ agent.** PTY is for the human; Pi bash tools are separate.

---

## Electron Security Baseline (mandatory, not optional)

- `contextIsolation: true`
- `nodeIntegration: false` in renderer
- `sandbox: true` where practical
- Narrow preload surface with explicit Zod-validated allowlist
- IPC sender validation for all privileged handlers
- Strict CSP
- No renderer access to Node built-ins

---

## Phase 0 — Electron Shell + Pi SDK Bridge

**Goal:** prove the Electron shell can host a Pi session and stream events to the renderer safely.

Build:
- Electron + SolidJS + Vite + Tailwind app shell
- Secure preload bridge with typed, Zod-validated IPC channel map
- Main-supervised `SessionHost` sidecar: creates Pi `AgentSession`, sends validated `AgentSessionEvent` envelopes to main/renderer, and handles prompt/steer/followUp/abort commands
- Basic agent conversation view: streaming text, thinking blocks, tool execution cards (name + expandable output)
- Model selector using `ModelRuntime.getAvailable()`
- Token/cost display from `turn_end` usage events
- Abort button wired to `session.abort()`
- Workspace folder picker (uses `cwd` for Pi session)

Acceptance criteria:
- User picks a folder, sends a prompt, sees streamed assistant response
- Tool calls appear as cards (name, collapsible output)
- Token usage and cost update after each turn
- User can abort a running turn
- Worker crash or SDK throw does not crash the app
- Renderer has zero access to Node APIs
- Every IPC payload is Zod-validated at receive

Out of scope: session persistence, session list, customizations, terminal.

---

## Phase 1 — Workspace + Session Tree Browser

**Goal:** build the sessions sidebar shown in the reference UI — workspace-grouped, with token badges, session names, timestamps.

Build:
- Workspace model in SQLite (Electron main): canonical resolved path, display name, last opened
- Recent workspaces list + open new folder flow
- Session index read-model in SQLite: scan `~/.pi/agent/sessions/`, extract header + last session_info + total tokens/cost + last message timestamp, upsert by session file path
- Session list sidebar: workspace sections, session names (from `session_info` entries or first user message), token/cost badge, relative timestamp, active indicator
- Resume existing session via `SessionManager.open(path)`
- New session in current workspace
- **Session list filter/sort popover** (triggered from `≡` icon in sessions header):
  - Sort by Created (default, checkmarked) / Sort by Updated
  - Group by Workspace (default, checkmarked) / Group by Time
  - Show Recent Sessions (default) / Show All Sessions
  - ~~Collapse All Groups~~ — deferred: the state driving it was retired as dead code; rebuild deliberately if still wanted (see `STATUS.md` follow-ups)
- Session search/filter by name
- Git branch detection for active workspace (read-only, no staging)

Acceptance criteria:
- App reopens last workspace and its sessions on restart
- Session list groups by workspace (default), with toggle to group by time
- Sort by Created and Sort by Updated both work correctly
- "Show Recent Sessions" filters to sessions from the last N days; "Show All Sessions" shows the full list
- ~~"Collapse All Groups" folds all workspace sections~~ (deferred — not built)
- Token/cost badges match Pi's own session stats
- Duplicate/symlinked workspace paths do not create identity conflicts
- Resuming a session restores the correct session file and continues the tree
- Session tree structure is NOT flattened — parentId links are preserved in SQLite index for later tree view

---

## Phase 2 — Customizations Panel

**Goal:** surface Pi's extensibility model (extensions, skills, prompts, themes, packages) with provenance, trust controls, and first-class resource creation.

Build:
- **Customizations modal/overlay** with sidebar nav: Extensions, Skills, Prompts, Themes, Packages — full-panel design with sidebar navigation
- Sidebar shows count badges per resource type
- **Model selector** at the top of the panel (shows active provider/model, allows switching within the panel)
- **AI generation wizard**: natural-language description input at top (e.g. "Prefer concise commits, thorough reviews, and tested code") → auto-generates extension/skill/prompt file content as a starting point. OpenPi sends the description to the active Pi session as a structured prompt; the agent writes the resource files into the correct Pi directories.
- Per-resource sections with descriptions and `New…` / `Browse…` actions:
  - **Extensions**: define custom tools, event hooks, compaction logic — `New…` opens an editor scaffold (TypeScript with `ExtensionAPI` type stub)
  - **Skills**: create SKILL.md files for domain workflows — `New…` with template
  - **Prompts**: create `.md` prompt templates — `New…` with frontmatter scaffold
  - **Themes**: theme JSON files — `New…`
  - **Packages**: browse/install Pi Packages from npm/git — `Browse…` opens package search
- Use Pi SDK `DefaultResourceLoader` to discover all resources; watch for filesystem changes and reload
- Per-entry metadata: name, source path, scope (user/project), package origin, enabled/disabled toggle
- Provenance badge: user-global vs project-local vs installed package
- **Extension trust gate**: show source path + warning + require explicit confirmation before enabling any extension

Acceptance criteria:
- Count badges match actual discovered resources from Pi directories
- AI wizard generates plausible resource file content via Pi session prompt; files land in correct Pi directories
- Extensions from project-local paths vs global paths are visually distinct
- Enabling a new extension shows source path and requires one-click confirmation
- `New…` scaffolds open with correct file template in an embedded editor
- Installing/uninstalling packages requires explicit user action (no silent installs)
- Reload resources updates all counts without app restart

---

## Phase 3 — Agent Mode + Message Queue Semantics

**Goal:** preserve Pi's steering/follow-up behavior in desktop UX.

Build:
- Visible message queue: steering queue entries and follow-up queue entries shown separately
- Steer input: available while agent is running, sent via `session.steer()`
- Follow-up input: queued for after agent stops, sent via `session.followUp()`
- Queue state driven by `queue_update` events
- Alt+Enter / keyboard shortcut to switch between steer and follow-up modes
- Clear queue button
- Pending message chips showing queued items
- Abort button restores pending messages to input
- Session tree view: navigate branches via `SessionManager.getTree()`, jump to entry, see compaction entries and branch summaries
- `/tree` equivalent: select earlier entry, continue from there (via `session.navigateTree()`)
- Fork session action (via `AgentSessionRuntime.fork()`)
- Session name editor (via `set_session_name` / `pi.setSessionName()`)
- Compaction status indicator (compaction_start/end events)

Acceptance criteria:
- User can send steering message while agent is mid-turn; it delivers after tool calls complete
- Follow-up appears in queue and delivers after agent stops
- Queue state is visible and clearable
- Session tree view shows parent/child relationships, not flat chat
- Forking creates a new session file with correct parentSession reference
- Compaction events are surfaced (e.g., "context compacted" entry in conversation)
- Abort clears pending queue to input field

---

## Phase 4 — Terminal Pane

**Goal:** production-quality shell terminal as a **bottom panel**, kept strictly separate from agent mode.

### Layout

The terminal lives in a **resizable bottom panel** below the agent conversation area — not a side-by-side pane. This matches the reference screenshot layout.

- Vertical split: agent conversation (top, flex) + terminal panel (bottom, resizable via drag handle)
- Panel has two tabs: **`Output`** and **`Terminal`**
- **`Output` tab**: streams Pi SDK stdout/stderr and OpenPi app logs (extension errors, SDK warnings, IPC diagnostics). Read-only. Auto-scrolls.
- **`Terminal` tab**: interactive shell (xterm.js + node-pty)
- Tab bar (top-right of panel): active tab name (e.g. `zsh - copilot-proxy`) + `+` new terminal + split dropdown + detach + close tab + close panel buttons
- Panel can be fully hidden (keyboard shortcut) and restored

Build:
- xterm.js terminal with fit/webLinks/search addons
- node-pty PTY lifecycle in Electron main: spawn, resize, write, close
- Shell auto-detection (user's default shell from env)
- Copy/paste/right-click context menu
- Multiple terminal instances (tabs) with per-tab title from process cwd
- Resizable split panel (store height in SQLite prefs; restore on relaunch)
- **`Output` tab**: subscribe to Pi SDK `extension_error` events and app-level IPC error channel; line-buffered display with timestamp prefix
- Command/output block capture: group command + output + exit code + cwd + timestamp
- Blocks stored in SQLite for session history
- Terminal mode is a distinct mode from Agent Mode — shell terminal is not a Pi input surface

Acceptance criteria:
- Terminal opens in bottom panel (not a modal or side pane)
- Output tab shows Pi SDK extension_error events and app logs in real time
- PTY resizes correctly when panel is resized
- Panel height persists across app restarts
- Multiple terminal tabs each spawn an independent PTY
- Terminal process exits cleanly when tab closes
- Terminal pane has zero knowledge of Pi session state or agent events

---

## Phase 5 — Git Source Control Panel + Diff Viewer

**Goal:** make agent file edits visible, reviewable, and committable — persistent right panel + inline split diff.

### Git Source Control Panel (persistent right panel)

This panel is always visible alongside the conversation, not just post-agent-run:

Build:
- **"Changes" tab**: live `git status` watch via `chokidar` on the workspace `.git` directory
- File list with per-file: relative path, parent directory, status badge (M = modified, A = added, D = deleted, R = renamed), `+N -N` line-count delta
- **Branch Changes** header: total `+N -N` across all changed files
- File click → opens split-pane diff viewer in the center panel
- **Commit workflow** (all executed in Electron main, never renderer):
  - Stage individual files or all files
  - Commit message input
  - `Commit` button → runs `git add <specific-files> && git commit -m "..."` via Electron main
  - Commit dropdown: Commit, Commit & Push, Amend
- **"Files" tab**: project file tree browser
- All git mutations (stage, commit, push, revert) run exclusively in Electron main via `simple-git` or direct child_process — never via Pi tools, Pi SDK, or renderer code

### Split-Pane Diff Viewer (center panel, activated by file click)

Build:
- **Side-by-side split view**: old (left) + new (right) columns — matching the reference screenshot
- Syntax-highlighted code using workspace language detection
- **"N of M" file navigation** with ← → arrows cycling through all changed files in order
- Diff lines: red for removed, green for added, neutral for context lines
- Collapsed sections for large unchanged regions (e.g. `26 hidden lines`)
- Hunk-level accept/reject: UI collects intent; Electron main executes `git apply` or `git checkout -- <file>`
- Diff computation in Electron main via `simple-git diff`, sends structured hunk data to renderer — never raw git output
- `@pierre/diffs` renders hunk blocks; swap point is the adapter between hunk data and renderer
- Session-linked diff: agent run → changed files list auto-updates the panel

Acceptance criteria:
- Changes panel updates within 1s of a file write in the workspace
- File badges (M/A/D) and `+N -N` counts match `git diff --stat` output
- Clicking a file opens its split-pane diff in the center panel
- `N of M` navigation cycles through all changed files in order
- Commit workflow stages only the specified files — no accidental `git add .`
- Renderer never calls git directly; all mutations go through Electron main IPC
- `@pierre/diffs` can be swapped via a local adapter without touching git logic
- Hunk accept/reject correctly applies or reverts the specific hunk

### Comprehensive Git Workflow Roadmap (Zed-style reference, adapted)

**Status: shipped (v0.2.15-era audit).** All nine slices below have live implementations: grouped changes panel with conflict sections and stage/unstage/discard, a read model carrying upstream/ahead/behind/remotes/tags/stash-count and merge/rebase/cherry-pick state, a commit composer with amend/signoff and an AI-generated draft from the staged diff, a sync menu (fetch/pull/pull-rebase/push — force-push deliberately absent), a branch/stash picker with dirty-worktree checkout refusal, a commit graph with details pane and GitHub links, hunk-level stage/revert, conflict modals, and the agent-aware banner with changed-file pinning. Worktree support exists beyond the original list. Remaining polish lives in `STATUS.md`, not here.

**Goal:** make OpenPi's Git surface mature enough for agent-assisted development: inspect history, understand branch/remote state, review agent edits, stage safely, commit cleanly, and sync deliberately without leaving the workbench. Zed is the interaction reference, but OpenPi must adapt it around agent safety, main-owned Git authority, and review-before-commit workflows.

**Brutal screenshot audit — what is worth copying:**
- Zed's Git graph works because history, branch labels, author/date/short SHA, selected commit details, changed-file list, and `View on GitHub` are visible in one flow; OpenPi needs that same traceability before users trust agent commits.
- Branch and stash pickers are compact and keyboard-friendly: `Branches` / `Stash` tabs, search-first switching, current-branch checkmark, remote rows, and empty stash state. OpenPi should copy the workflow, not the exact visual density.
- The right source-control dock has strong state signaling: empty `No changes to commit`, disabled `Stage All`, branch chip, fetch/sync dropdown, commit message box, and commit-mode dropdown. OpenPi should keep these affordances because they reduce accidental Git actions.
- Remote operations are explicit menu choices (`Fetch`, `Fetch From`, `Pull`, `Pull (Rebase)`, `Push`, `Push To`, `Force Push`) with shortcuts shown. OpenPi should expose the choices but gate destructive/high-risk actions.
- Commit actions include `Commit Tracked`, `Amend`, and `Signoff`; OpenPi should support these as deliberate modes only after staged/tracked file semantics are clear.

**What not to copy blindly:**
- Do not turn OpenPi into a full Zed/VS Code clone: no broad source editor, no always-primary history graph, and no Git feature that competes with the agent conversation unless it improves review/commit safety.
- Do not expose `Force Push`, checkout, reset, discard, amend, or rebase as one-click actions; require confirmation, clear affected branch/remote labels, and main-process policy checks.
- Do not let renderer code compute Git truth or execute Git commands. Renderer shows intent only; Electron main owns status, refs, diffs, staging, commits, sync, and conflict detection.
- Do not hide empty/error states. `No changes`, `No stashes`, detached HEAD, missing upstream, merge/rebase in progress, and auth failures need explicit UI states.

**Build in thin slices:**
1. **Git read model v2:** main-owned snapshot containing worktree status, staged vs unstaged files, branch, upstream, ahead/behind counts, remotes, tags, stash count, merge/rebase/cherry-pick state, and last fetch time.
2. **Source-control panel v2:** grouped `Staged` / `Unstaged` / `Untracked` sections, per-file stage/unstage/discard intent buttons, `Stage All` disabled when unsafe, empty-state copy, and visible branch/upstream/ahead-behind status.
3. **Commit composer v2:** commit summary/body fields, author preview, signoff toggle, amend mode, commit tracked vs commit staged distinction, validation for empty messages/no staged files, and optional AI draft commit message based on the selected diff.
4. **Remote sync menu:** fetch, fetch-from, pull, pull-rebase, push, push-to, and force-push entries with disabled states, shortcut hints, progress output, and protected-branch/high-risk confirmation gates.
5. **Branch/stash picker:** search-first branch switcher with local/remote grouping, current branch checkmark, create branch action, checkout confirmation for dirty worktrees, stash list/apply/pop/drop with empty/error states.
6. **History graph:** searchable commit list with simple graph lanes, branch/remote labels, author/date/short SHA columns, selected commit details, changed files with stats, and GitHub/open-remote links when a remote URL is recognized.
7. **Review-first diff integration:** selected history commit or changed file opens the split diff viewer; hunk stage/unstage/revert operates through main-owned patch application with preview and rollback on failure.
8. **Conflict and operation states:** show merge/rebase/cherry-pick in progress, conflicted files, continue/abort intent buttons, and clear blockers instead of pretending normal commit flow still applies.
9. **Agent-aware Git workflow:** after a Pi turn modifies files, pin the changed-file set, offer `Review agent changes`, optionally generate a commit message from the diff, and never commit files outside the user's selected scope.

**Acceptance criteria:**
- Worktree status matches `git status --porcelain=v2 --branch` and staged/unstaged sections match `git diff --name-status` / `git diff --cached --name-status` fixture repos.
- Ahead/behind, upstream, remotes, and branch labels match `git branch -vv` and `git for-each-ref` fixtures, including detached HEAD and no-upstream cases.
- Remote sync actions surface progress and failures; force push, rebase, reset/discard, and checkout with dirty worktree require explicit confirmation.
- Commit actions never use `git add .` or `git add -A`; tests assert only selected paths are staged or committed.
- History graph can open selected commit details and changed-file diffs without blocking the live source-control panel.
- Stash and branch pickers have keyboard search, empty states, and safe dirty-worktree behavior.
- Agent-generated commit messages are suggestions only; user can inspect diff and edit before committing.
- Renderer has no Git execution path; all Git tests exercise Electron-main modules or pure adapters with fixture repos.

---

## Phase 6 — Trust, Policy, and Release Hardening

**Status:** ✅ Implemented (9/10 — see blocker below). Build slices 1–9 are done: workspace trust model, resource provenance inventory, extension/package enablement gates, protected path policy, high-risk mutation confirmation, secret storage and redaction, settings/capability surface, diagnostics/export bundle, and SQLite durability/startup safety. All live in `electron/protectedPaths.ts`, `electron/secretRedact.ts`, `electron/customizations.ts`, `electron/sessionIndex.ts`, and their IPC handlers in `electron/main.ts`.

**Remaining blocker:** slice 10 (release signing/notarization) requires Apple Developer secrets and a Windows signing plan — secrets that OpenPi cannot provision in code. CI infra is ready (`.github/workflows/release.yml:76-80`); the org needs to supply APPLE_ID, CSC_LINK, etc. The roadmap will be updated when signing is live.

---

## Phase 7 — Inspect, Review, Polish

**Goal:** polish the **human-facing** workbench — legibility, review gates, evidence — not parity with Kun/DODO/senpi feature lists. Phase 6 policy is shipped; Phase 7 is **quality and agency**.

**Priority order** (do higher items before cosmetic parity):

| P | Slice | Why |
|---|---|---|
| **P0** | **Automated tests** ✅ (core posture) | 948 tests across 132 files: IPC Zod roundtrips, session index/SQLite, PTY, permission/protected-path gates, git read models, plus a **shipped-path e2e** that drives the real bundled sidecar (fixture extension through the real loader, event-order assertions) — all in CI on Linux/macOS/Windows. Remaining gaps tracked in `STATUS.md`. |
| **P0** | **Unified Review tab MVP** ✅ | Human quality gate after agent writes: Review source dropdown for Git changes vs Last turn changes, snapshot-backed file accordions, Keep/Revert/Revert all, without blocking Pi’s tool loop. |
| **P0** | **Pre-apply diff review** ✅ (v0.2.11) | Opt-in gate that stops Pi’s `edit`/`write` before the write lands; hunk review inside OpenPi. Follow-up: route `write` through the review modal. |
| **P0** | **Live token/cost per turn** ✅ | Inspectability during streaming, not only post-`agent_end`. Shipped: composer badge + usage rows. |
| **P1** | **Session map v2** ✅ (v0.2.10) | Pi’s tree model visible: branches, compaction, labels, navigate/fork. Shipped; subagent card polish remains. |
| **P1** | **Subagent/task card polish** | Expand/collapse, abort — UI on existing OpenPi subagent tools; don’t add new agent runtimes. |
| **P2** | **Workbench context bridge** ✅ | Visible-file reporting, passive terminal snippet, and explicit terminal selection (`⌘L` / `"Add to chat"` → `<terminal_selection>` chip) shipped. |
| **P2** | **Auto-updater** | Release hygiene once signing (Phase 6 #10) exists. |

Build notes:
1. **Testing strategy execution** — IPC Zod roundtrips, fake `AgentSession` fixtures, SQLite upserts, PTY smoke, permission tests in Vitest.
2. **Unified Review MVP** — shipped as a Review tab with Git changes / Last turn changes sources. Last-turn changes are snapshot-backed, coalesced per file, rendered as expandable file rows with proper diffs and Keep/Revert/Revert all. Review diffs now support OpenCode-style line comments: hover `+`, content-row click/drag selection, multi-line highlight, saved annotations, composer chips, and structured `<file_comment>` prompt context. Hunk-level review has since shipped (last-turn hunk Keep/Revert, and the opt-in pre-apply hunk gate in v0.2.11); richer merge UI remains open.
3. **Live token/cost per turn** ✅ — conversation header during `message_update` / `turn_end`.
4. **Session map v2** ✅ — tree UI over JSONL `parentId` / compaction entries.
5. **Subagent/task cards** — richer cards for `Agent` / task tooling already in use.
7. **Context bridge** — visible-file reporting shipped; optional terminal-snippet attachment is the remaining leg.
8. **Auto-updater** — `electron-updater` wired to release channel.

Acceptance criteria:
- `npm test` green for IPC, session index, PTY, permission gates (expand suites as needed).
- Agent tool edits can be reviewed in the unified Review tab as Last turn changes with safe snapshot-backed Keep/Revert/Revert all (P0 MVP shipped); diff line comments preserve selected file snippets as structured prompt context; hunk-level review remains future polish. Pre-apply review ships as the opt-in `.pi/extensions/openpi-preapply-review/` gate (Settings → General → Agent policy): Pi's `tool_call` hook previews `edit`/`write` and blocks the write when the user denies, and inside OpenPi an `edit` call opens a hunk review where unselected entries are dropped before Pi's tool runs, with a turn-scoped skip for long refactors.
- Turn-level token/cost visible while streaming (P0).
- Session tree navigable with fork actions (P1).
- No new features justified only by external “Codex replacement” or Kun stacks.

---

## Phase 8 — Durable Runtime Migration

**Goal:** move the agent runtime from the pi-coding-agent SDK surface to `@earendil-works/pi-durable` without losing a shipped feature and without ever losing session history. Full analysis: `docs/decisions/2026-10-27-durable-runtime-remote-surfaces.md`.

**Sequencing (each slice ships behind the previous one; the SDK path stays the default until the 8.3 cutover gate passes):**

1. **8.1 — Parallel prototype (no user switch):** a `Harness` over Node SQLite in Electron main driving one conversation end-to-end (prompt → tool call → answer) through adapter modules only; `watch()` ops mapped onto the existing tool-card renderer. Shipped-path test drives both runtimes.
2. **8.2 — Parity:** customizations (skills/prompts/themes → prompt sections and tools reading the existing Pi directories), extension compat loader (user/project `.ts` extensions → registry installs), `.pi/mcp.json` → MCP bridges with namespaces + deferred tools, trust/policy gates via `beforeTool` block hooks (pre-apply review equivalent), session index reading the durable store.
3. **8.3 — Cutover gate:** one-time importer JSONL v3 → durable conversations (originals never rewritten); runtime choice behind a setting, default flips only when the parity matrix and shipped-path suites pass on all platforms.
4. **8.4 — Durable-native cutover & cleanup:** execute the 4-stage migration in `docs/decisions/2026-12-08-durable-native-architecture.md` (Stage 1 durable parity → Stage 2 `pi-ai` + `safeStorage` auth/models/FS customizations → Stage 3 Main-process `Harness` + unified `openpi.sqlite` + `OpenPiConversationView` → Stage 4 remove `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and `better-sqlite3`). Keep the JSONL v3 reader/writer strictly for one-time import and `/export-session`.

**Acceptance:** same user-visible features on both runtimes (session sidebar, tool cards, steer/follow-up/abort, customizations, MCP/codemode, pre-apply gate, Git review flow); no session history lost across the import; pin + adapter test suite runs on every pi-durable bump.

**Cutover gate — two separate events, two separate bars.** *Opening the gate* means an opted-in session may run on the durable runtime (`sessionCommands` added to `WIRED_DURABLE_CAPABILITIES` in `electron/pi/sessionLifecycle.ts`). *Flipping the default* means new sessions use it without opting in. Items 4 and 5 blocked **opening**. Items 6, 7, 8 and 9 additionally blocked **flipping the default**; items 6 and 8 are now done. Item 3's prompt-turn spec stays a manual pre-release check permanently, which is what item 8 decided.

**Status: ✅ Phase 8 complete — Durable-native runtime shipped on `main` (2026-12-09).** All 4 stages (parity, `pi-ai` + `safeStorage` credentials/models, Main-process `MultiDurableHarness` + unified `openpi.sqlite` + `OpenPiConversationView`, and full removal of `@earendil-works/pi-coding-agent` / `pi-tui` / `better-sqlite3` / sidecar) plus Durable Session Map (`/map`) and Native Subagents UI are merged and gated in CI (`tests/durableConfinement.test.ts`, `tests/e2e/durableGate.spec.ts`).

**Phase 9.1 — SSH Remote Workspaces:** ✅ Shipped on `main` (PR #156): `@earendil-works/pi-env@1.8.0` `MultiExecutionEnvManager`, `WorkspaceEnvDoc` persistence across restarts/forks/subagents, notarization-safe `.gz` remote daemon archival (`pruneNativePrebuilds.cjs` + `piEnvDaemonResolver.ts`), POSIX-normalized remote policy & async remote pre-apply review, full main-process local-only guards, read-only remote file preview/directory listing, and explicit TOFU `SshWorkspaceModal`.

Item 7 was the final gate before flipping the default; the owner explicitly accepted `chooseDurableModel`'s logged first-available fallback on 2026-12-08 after verifying `@earendil-works/pi-coding-agent@1.8.0` still does not export `findInitialModel`. Item 9's two halves (extension-provided providers and the pre-apply review gate through `beforeTool`) and per-extension status surfacing (#91) are already shipped.

1. **Done:** the five blockers that blocked the first gate attempt are closed — replacing a durable session aborts its run before closing the harness; a failed start puts the previous session back (durable included, read before the teardown, reopened with its own workspace and trust); `/`-prompts reach the harness expander instead of being refused; `list_slash_commands` and the trust commands read the serving runtime's workspace; a template is expanded exactly once.
2. **Done:** a real session is driven through the renderer on this runtime — `tests/e2e/durableGate.spec.ts` (needs `OPENPI_E2E_DURABLE=1` and `sessionCommands` wired). It covers preference routing, the cutover decision, harness open, session start, the shell command path and the export; the prompt turn through the model is the separate spec in item 3.
3. **Done:** a prompt turn through the model — `tests/e2e/durablePrompt.spec.ts` (#67) types a prompt into the real composer and asserts the model's answer on screen and in the exported tree. The model is reached through `models.json` rather than an extension, because `registerProvider` is `'unsupported'` on this runtime (`electron/pi/durable/extensionCompat.ts:44`) and production never passes `registerProviders`; the spec pins `hive/deepseek-ai/deepseek-v4.1-flash-1017` and needs `HIVE_API_KEY`, so it stays a manual pre-release run permanently — item 8 made the shell-turn spec the automated gate and left this one hand-run on purpose. It asserts an assistant entry with `stopReason: 'stop'` containing a token the model must *assemble*: an assertion on a token the prompt also contains would pass on the echoed prompt or on a failed call, which still stores a `'error'` assistant entry and still exports.
4. **Done:** a harness open that fails releases what it started — `electron/pi/durable/release.ts` closes the MCP bridge, the harness and the store, used by both throwing windows (`registry.install` on a duplicate MCP tool name, `harness.root` on a store that rejects its first commit; `loadCustomizationsExtension` cannot throw, so it needs no window). Separately, `connectServer` (`electron/pi/durable/mcp.ts`) now closes its client when `listTools` fails: `connect` spawns the process and that session is never tracked, so it leaked one process per open. Both are pinned by tests that fail when the fix is reverted (`tests/durableHarnessLeaks.test.ts`, `tests/durableMcp.test.ts`).
5. **Done, with one limit stated below:** a restart during a run resumes the in-flight prompt. pi-durable already kept the unsettled task and re-pended it on open, but dispatch waits for scheduling to be enabled, and nothing enabled it — so an interrupted prompt was not resumed by the restart and instead ran later, silently, behind whichever command next enabled scheduling. A reopen now waits for idle (`electron/pi/durableSession.ts`), which enables scheduling *and* settles with the resumed run (`waitForIdle` calls `resume` itself, so a separate `resume()` would be redundant), then exports the answer. The resumed run also announces itself: a snapshot carrying a live run now emits `agent_start` (`electron/pi/durable/wire.ts`), without which the app showed a run it never saw start and offered no Stop for work that could be running tools. A task that still fails at the restart limit is no longer silent: `onReport` is forwarded to the app's output (`electron/pi/durableHost.ts`). Pinned by `tests/durableRestartRun.test.ts`, which crashes by closing the harness directly — `stop()` aborts first and an aborted task is correctly not resumed — and fails if the settle-then-export is replaced by a plain export, by no export, or by ignoring the snapshot's run. **Limit:** a crash during the *first* prompt of a brand-new session still loses that prompt — a start writes no file (it sends `session_ready` and nothing else, a contract the session tests pin), so the next launch has nothing to reopen. Everything after the first export resumes. Fixing it means writing the header at fresh start, which changes that contract and would list empty sessions in the index: a separate change, not an understated part of this one.
6. **Done:** a store id naming a Windows reserved device (`CON`, `NUL`, `COM1`, `LPT9`, and any of them with an extension) is refused by the header schema instead of failing later at store open. The earlier wording did not say *which* id: the only one joined into a path is the header's `storeId` (`electron/pi/durableHost.ts`), and a fresh session's id is the SDK's `uuidv7()`, so the reachable input is a hand-edited or foreign session file, not any name the app writes. The SDK path never reads that marker, so this was a durable-only gap, not a shared bug. Guarded in `electron/pi/durable/resumeFile.ts` next to the `..` and trailing-dot checks, with tests for both directions: reserved names rejected, and ordinary ids that merely start like one (`console`, `com5x`, `com10`, `null-1`) still accepted. The failure itself was not reproduced on Windows; the guard pins the naming rule, and refusing costs a fallback to the SDK path rather than data. `COM0`/`LPT0` are deliberately allowed: observed Win32 behaviour uses 1–9, and refusing a legitimate id costs more than accepting a contested one.
7. **Known divergence, accepted by owner decision (2026-12-08), still measured:** the durable runtime approximates the SDK's model choice — it implements the stored-default and first-available rules but not the SDK's private per-provider default table (`electron/pi/durableModel.ts`). Visible in the log; not persisted. `tests/durableModelOracle.test.ts` uses the SDK's own public entry (`createAgentSession`, offline, temp `auth.json`) as the oracle instead of restating that table: it pins that both agree when a usable default is stored, and pins that they differ when none is. Verified on `@earendil-works/pi-coding-agent@1.8.0` that `findInitialModel` is still not exported (`exports` remains `.` and `./rpc-entry` only). **Owner decision (2026-12-08):** accept this logged first-available fallback when no stored default is usable (picking a model explicitly makes both runtimes agree) and flip the default runtime to `durable`.
8. **Done for the shell-turn spec, decided 2026-11-01:** CI runs the durable witness automatically. Before this, `.github/workflows/e2e.yml` was manual dispatch only and both specs skipped without `OPENPI_E2E_DURABLE=1`, so a regression in either passed all eight checks. `durablePrompt.spec.ts` is still not CI-ready and is not being made so: it needs `HIVE_API_KEY` and reads the developer's real `~/.pi/agent/models.json` for the `hive` provider. A stubbed endpoint plus a checked-in provider definition was the other option and was not pursued — it costs a fixture model server on every PR to cover one seam that the release check already covers by hand. **Decision: the shell-turn spec alone is the automated gate.** It needs no model and no secret, so it can gate every PR: the Linux build leg in `.github/workflows/ci.yml` now runs `tests/e2e/durableGate.spec.ts` under xvfb with `OPENPI_E2E_DURABLE=1`, pinned by `tests/ciDurableGate.test.ts` (which fails if the step, its Linux guard or the flag is removed, or if the spec file stops being named). That spec covers preference routing, the cutover decision, harness open, session start, the command path and the export. It does **not** cover the agent loop: the model is never called, so a regression in provider selection from `models.json`, in the bundled sidecar's streaming call, in assistant events crossing `wire.ts` or in exporting an assistant entry stays unguarded in CI. In-process unit tests cover the loop itself with a real harness and a faux provider (`tests/durableSession.test.ts`, `durableParity`, `durableRestartRun`); the built-app seam is what the manual prompt-turn check exists for. The **prompt turn stays a manual pre-release check**: automating it would put `HIVE_API_KEY` in CI and read the developer's own `~/.pi/agent/models.json`, making the gate secret-bearing and machine-dependent, and a flaky model round-trip is a poor gate. Run `durablePrompt.spec.ts` by hand before any release that touches the agent loop; `e2e.yml` remains the manual dispatch for the non-durable e2e set: it sets neither `OPENPI_E2E_DURABLE` nor `HIVE_API_KEY`, so both durable specs skip there and must be run locally.
9. **Done for the review gate and per-extension surfacing (#91); third-party extension `tool_call` hooks still do not run:** the durable runtime has no extension host, so an extension's own `tool_call` handler is never invoked (`durable/registry.ts` installs only customizations, `openpi.policy`, and `openpi.review`).
   - **Done — extension-provided model providers.** `electron/pi/durable/providers.ts` registers them before the model is chosen, so a user whose only model comes from an extension no longer gets "no model has credentials". Covered: `~/.pi/agent/extensions`, the global `settings.json`'s `extensions`, `pi install`ed packages, and both `registerProvider` forms. The **workspace's own** extensions stay out on purpose: `getModelRuntime()` is process-wide, so a workspace-supplied provider would serve every later session, and a provider config carries a `baseUrl` and `apiKey`. Virtual models are refused with a warning, because their `route` needs a bound runner this path never binds. Both register forms are drained and availability is refreshed afterwards (an auth-resolved native provider is not usable until `refresh`, which is what the SDK does too). Pinned by `tests/durableProviders.test.ts`; capability `extensionProviders`. Known limit, shared with the SDK path: a package in the global `settings.json` that is not installed makes `reload()` reject, losing every provider with one warning.
   - **Done — the pre-apply review gate asks on this runtime.** `electron/pi/durable/review.ts` installs `openpi.review` as a `beforeTool` hook, so a user who enabled the gate now gets a prompt before a `write`/`edit` instead of edits applied silently. It is a **reimplementation of the gate's decision, not the gate file running**: pi-durable has no extension host to point at (its `Extension` is an in-memory code object installed through `Registry.install`, and `dist/harness/` ships no loader). What it reuses is `preview.ts`, imported from the extension so both runtimes describe a change identically — the hunk/diff rendering has one source of truth, bundled at build time (verified against `electron-vite build` output; the `extraResources` copy is for the SDK path and this import does not need it). The prompt rides the existing sidecar round trip (`extension_ui_request` → renderer dialog → `extension_ui_response` → `fulfillExtensionUiPending`) and emits `ui_prompt_start`/`ui_prompt_end` like the SDK path, so the dialog cannot outlive the wait. **Limits, all deliberate and tested:** approval is all-or-nothing (the SDK path drops unapproved hunks; a hook can only block or replace arguments wholesale, so a partial approval is refused with a reason that says so); a write whose diff cannot be rendered — an existing binary file, one over the read limit, an empty create — falls back to a text confirm rather than stepping aside, because a blind overwrite must still be asked about; a call whose arguments cannot be read at all steps aside, exactly as the SDK gate does; the "skip review for the rest of this turn" option is not honoured (the user is asked again, so it errs toward asking); and only `write`/`edit` are gated, matching the SDK gate — a `bash` command that writes a file is not reviewed on either runtime. **Abort ends the wait**: Stop, new session, reload and fork settle the prompt instead of holding the run for the timeout. A gate that fails to ask *throws*, and pi-durable blocks a throwing hook, so this fails closed. Pinned by `tests/durableReview.test.ts` (approve, deny, cancel, cancel-with-approval, no answer, gate off, irrelevant tools, the unrenderable-diff fallbacks, partial approval), `tests/durableReviewAsk.test.ts` (send, prompt start/end, expiry, abort releases the entry, send failure denies, timeouts) and `tests/durableReviewHarness.test.ts` (a real harness: a denied write leaves the file unwritten and the reason reaches the model; an abort ends a pending review).
   - **Done (#91) — per-extension durable status surfaced in Customizations → Extensions.** `electron/pi/durable/extensionCompat.ts` now reflects actual durable support (global `registerProvider` only; third-party `tool_call`, `registerTool`, commands, hooks, and all project-local extensions do not run) and is wired into `discoverCustomizations` (`electron/services/durableExtensionStatus.ts`) when `agent.runtime === 'durable'`. `ExtensionCard` shows `Inactive (durable)` / `Partial (durable)` badges and per-extension warnings naming inactive hooks (including `tool_call`) while clarifying that OpenPi's own pre-apply review gate is separate and unaffected. Pinned by `tests/extensionCompat.test.ts` and `tests/customizationsDurableCompat.test.ts`.
   - **Open — the SDK path's own leak.** A trusted workspace's project-local extensions register providers into the same process-wide runtime and stay there for later sessions. Trust already means arbitrary code execution in the sidecar, so this is not new, but it means "global only" on the durable path is a narrowing rather than a boundary. **Why this does not block the flip:** it is the SDK path's behaviour and stays exactly as it is today; flipping the default does not widen it, it narrows it. What would make it unacceptable is shipping a settings toggle that presents "project extensions" as a boundary — that is a UI-honesty problem to solve before such a toggle, not before the flip.

## Phase 9 — Remote Surfaces (SSH + Mobile)

**Goal:** let an owner monitor and gate OpenPi from their phone. The desktop is the **host** and stays the single authority; the phone is an **untrusted renderer** with the same main-process policy as the desktop renderer. Security requirements from `2026-09-13-remote-access-deferred.md` apply in full, plus the termux-audit negative checklist: **no tokens in query strings, no wildcard-interface binds, no static shared secrets; per-device pairing, revocable.**

1. **9.1 — Host feed & SSH execution:** Electron main exposes the durable `watch()` op stream to paired clients over loopback + SSH forwarding (shipped via `electron/remote`), and remote SSH workspaces use `@earendil-works/pi-env` (`RemoteExecutionEnv` + `scanHostKey`/`acceptHostKey`, keeping `Harness`, SQLite, and credentials local on desktop; see `docs/decisions/2026-12-08-durable-native-architecture.md`). Read-only by construction unless the owner opts into approvals/controls.
2. **9.2 — PWA mobile client (read-only):** session list, live conversation watch (tool cards, streaming text), token/cost. PWA, not a native app; no relay service.
3. **9.3 — Approvals from mobile (P1):** high-risk confirms and the pre-apply gate resolve from the phone; a deny is final and logged. Nothing applies without an explicit approve.
4. **9.4 — Prompt/steer from mobile (P2, shipped behind opt-in desktop toggle):** typed input (`prompt` / `steer` / `follow-up`) and `abort` over the paired channel, gated by a separate fail-closed `controlEnabled` toggle in Settings → General → Remote (always resets OFF on relaunch/disable) and policy-gated identically to desktop. See `docs/decisions/2026-12-08-remote-prompt-phase-9-4.md`.

**Explicitly out of scope:** Android/Termux local agent execution (the termux fork's embedding model), IM/Telegram-style agents, cloud relay, multi-user.

## Phase 10 — Agent Evidence Loop (Browser, Inbox, Plan Review)

**Goal:** keep checking an agent's UI work inside the workbench instead of leaving OpenPi to look at a dev server.

| Slice | Item | Status |
|---|---|---|
| P0 | In-app Browser (#301) — human-driven WebContentsView tab | ✅ (shipped in v0.8.0) |
| P0b | Agent browser control (`openpi.browser`, `docs/decisions/2026-12-13-agent-browser-automation.md`) | ✅ (shipped in v0.8.0; hardened in `#358`) |
| P1 | Agent inbox / activity model | ✅ (`#302`/`#308`: main-owned activity model, sidebar status dots, Needs attention group, rail badge, restart-gate orphan fix `#362`) |
| P1 | Plan & Walkthrough review via opt-in template | Cancelled (issue `#303`, PR `#325` reverted in `#338`; Orchestrator hands off directly without a blocking plan card per `docs/decisions/2026-12-17-orchestrator-mode.md`) |
| P2 | Editable/withdrawable queued messages, since-last-seen Changes, `⌘L` quote, Fork v2 | ✅ (editable/withdrawable queued messages, since-last-seen Review changes, terminal `⌘L` → composer chip, and Fork v2 `Forked from` lineage shipped) |

Checking an agent's UI work is the slowest part of reviewing it: today the human leaves OpenPi to look at a dev server and pastes descriptions back. An in-app Browser tab keeps that check inside the workbench, and its element picker turns "this button" into exact context the way `<file_comment>` does for code. Agent browser control later lets Pi show evidence — screenshots, console errors — instead of claims, which keeps the human as the quality gate. Electron main owns the browser, agent access is loopback-only by default, and nothing Pi already provides is reimplemented.

## Testing Strategy

Each phase gets the smallest reliable verification for its slice.

| Layer | Tests |
|---|---|
| IPC contracts | Zod schema roundtrip tests for every channel |
| Pi SDK integration | Fake `AgentSession` with deterministic event fixtures |
| Session index | SQLite upsert/query tests with fixture JSONL files |
| Renderer | Component tests for critical state (streaming, queue, tool cards) |
| PTY | Smoke tests: spawn shell, echo command, resize, exit |
| Diff/patch | Unit tests with fixture repos; accept/reject via git apply |
| Permission | Gate tests: blocked paths, destructive command detection |
| Durable harness | Adapter tests against a pinned pi-durable: commit/resume/watch roundtrips, readOnly enforcement, importer fixtures (JSONL v3 → durable) |
| Remote feed | Pairing/token tests, no-token-in-URL and loopback-bind assertions, op-stream replay from a cold client |
| E2E | Playwright: open workspace → prompt → see tool cards → diff |

---

## Non-Goals Until Proven Necessary

- **Second agent runtime** (Kun `serve`, custom HTTP loops) or senpi-style fork of `pi-coding-agent`
- **Requirement-first / SDD** product wizards (`.kunsdd`-style) as default workflow
- **“Official extension stack”** wizards marketing Codex/Kun parity
- **Write mode**, media generation workbenches; **IM/Telegram-style agents**
- Subprocess RPC isolation for Pi SDK (only if isolation is proven necessary)
- Cloud sync or collaboration
- Curated plugin marketplace (discovery UI is fine; marketplace is not)
- Full IDE replacement (CM6 editor ≠ VS Code)
- Custom Rust UI renderer
- **Mobile app / remote IDE surfaces** — **re-sequenced 2026-10-27:** no longer a blanket deferral; Phase 9 stages them (read-only → approvals → prompt) behind pairing and the security requirements. Headless 24/7 `openpi-daemon` extraction and multi-device access follow `docs/decisions/2026-12-20-openpi-daemon.md` (Path B). Still non-goals: native mobile app, relay service, and multi-user cloud sharing. See `docs/decisions/2026-10-27-durable-runtime-remote-surfaces.md`.
- Scheduler / cloud agents
- Automatic third-party package installation
- Rewriting Pi's agent loop, plan mode, todos, or MCP inside OpenPi main
- Forking Warp or OpenWarp
