# Coca Project Rules

Zero-Electron headless daemon + web workbench (**ADE — Agentic Development Environment**) for [Pi](https://pi.dev) hosted on `@earendil-works/pi-durable@1.10.0`. Strictly a coding ADE — personal Jarvis / non-tech life ops belong to `pot`, never Coca.
Read `docs/decisions/2026-12-25-coca-ade-architecture.md`, `docs/plans/2026-12-25-coca-ade-roadmap.md`, `STATUS.md`, `ROADMAP.md`, `docs/development/prWorkflow.md`, and `docs/development/agentReference.md` on demand.

## Architecture & Authority

- **Renderer is render-only (`src/`):** SolidJS + TypeScript + Vite + Tailwind + `@pierre/diffs` — zero filesystem, shell, processes, patches, Git mutations, SQLite, secrets, or Pi imports. Served over HTTP by `daemon/webUi.ts`. Desktop ADE cockpit (`> 768px`) + dedicated Mobile Companion (`<= 768px`, never CSS-shrunk desktop chrome).
- **Node host owns runtime authority (`daemon/` + `server/`):** `coca` CLI (`daemon/cli/`), standalone daemon (`daemon/runtime.ts`), HTTP/SSE/WS control plane (`server/remote/`), `MultiDurableHarness` (`server/pi/durable/`), PTY (`@lydell/node-pty`, moving to detached `pty-host` child process), out-of-band policy/gates (`parkAtGate`), **all Git mutations** (explicit paths only — never `git add .` / `-A`), unified SQLite (`node:sqlite` via `@earendil-works/chord/sqlite/node`, zero `better-sqlite3`), and AES-256-GCM credentials (`COCA_KEY_FILE` / `COCA_MASTER_KEY`).
- **Data & worktree roots:** Default data dir `~/.coca` (POSIX) / `%APPDATA%\Coca` (Windows). Managed Git worktrees MUST live **outside** `COCA_DATA_DIR` (`~/.coca-worktrees/`). Active + legacy roots (`~/.coca`, `~/.openpi-daemon`, legacy OS-default `OpenPi`) stay hard-protected in `protectedPaths.ts` and OS sandboxes (`macosSandbox.ts`, `linuxSandbox.ts`).
- **Pi durable owns agent semantics:** `@earendil-works/pi-*` only; zero `pi-coding-agent` / `pi-tui` / `electron*` imports (enforced by `tests/durableConfinement.test.ts` and `scripts/build-daemon.mjs`). Keep built-in tools minimal: only approved first-party `coca.*` (legacy `openpi.*` retiring in `PR 0b`) durable extensions backed by a decision doc, privileged work in `server/`, and `deferred` tools unless justified.
- **Remote access:** `cloudflared` (`--protocol http2`) + Cloudflare Access + custom domain (no VPN/Tailscale assumption). Untrusted browser/mobile clients never run the agent.

## Security Boundaries (mandatory)

- Authenticate every HTTP/SSE/WS endpoint; enforce `Host` / `Origin` / `Sec-Fetch-Site`, fail-closed `401`/`403`, and `HttpOnly; SameSite=Strict` cookies for `/api/files/*`. Never bypass Cloudflare Access on the tunneled port (direct Mac access uses a separate non-tunneled Unix socket `0600` or `trustProxy: false` loopback listener).
- Never proxy Live Dev Preview under the Coca origin — use a separate single-level hostname + dedicated CF Access app and strip `Cookie` / `Authorization` / `Cf-Access-Jwt-Assertion` upstream.
- Strict CSP (`default-src 'none'`, `manifest-src 'self'`, `frame-ancestors 'none'` HTTP-header only; omitted from `index.html` meta; add `worker-src 'self'` when shipping `/sw.js`) synced across `index.html` and `daemon/webUi.ts`.
- Never relax macOS Seatbelt `.git` write denies; never follow symlinks on secret, key, config, DB, backup, or unit-file reads/writes (`lstatSync` + `O_NOFOLLOW` + `fstatSync` `dev`/`ino`, `0700` dirs / `0600` files).
- Scrub `COCA_*`, `OPENPI_*`, `CREDENTIALS_DIRECTORY`, and secret-named env vars from agent `bash`, MCP servers, and PTYs (`server/services/envScrub.ts`). Erase master-key and backup-passphrase env vars unconditionally on read.
- Never persist PTY scrollback or SSE token deltas in SQLite; never hot-reload agent-authored code into the host daemon; shared interactive execution requires Gondolin micro-VM (`viewer` links stay strictly read-only, zero PTY/mutate RPC).

## Development Rules

1. **SDK/durable first.** Use `@earendil-works/pi-durable` and `@earendil-works/pi-*` primitives before writing custom logic.
2. **Small verified slices.** Verify with `npm run format`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, and `npm run smoke:daemon`.
3. **Zod at every IPC/HTTP/JSON boundary; strict TypeScript.** No `any` (`unknown` + Zod/predicates); `interface` for object shapes (`type` for unions/aliases and `defineDoc<T extends JsonObject>`); exhaustive `never` switches; no `!` assertions; discriminated unions with `type`; `import type` for type-only imports.
4. **Permission before mutation.** Out-of-band policy lives in `server/` (`ToolTask.beforeTool` + durable `parkAtGate`), not in renderer or prompt prose.
5. **Human is the quality gate.** Favor inspectability, mechanical proof, and review clarity over speculative features.
6. **File size & naming.** Max 300 LOC per handwritten file (exempt: generated files, CSS, framework contracts, `AGENTS.md`, `ROADMAP.md`, `STATUS.md`). Prefer 1-word filenames (`Sidebar.tsx`, `useX.ts`, `<source>.test.ts`).
7. **Issue-first PRs.** Approved issue → branch from `origin/main` → tests → PR. No direct commits to `main`, no auto-merge, no AI approval in place of a human.
8. **Clean-slate `openpi` → `coca` cutover.** Approved pre-1.0 cutover (`PR 0b` removes legacy `openpi.*` storage/cookie/env/DB-migration shims), EXCEPT keep `OPENPI_*` scrubbing (`server/services/envScrub.ts`) and legacy roots (`knownProtectedDataRoots`) hard-protected while old directories may remain on disk.

## What Not To Do

- Do not flatten Pi session trees into a linear chat log.
- Do not let renderer code act as patch, secret, or Git authority.
- Do not add a second agent runtime, reimplement Pi MCP/codemode/tool-search, or import `pi-coding-agent` / `better-sqlite3` / `electron*`.
- Do not silently install or enable third-party packages or untrusted project configs.
- Do not add non-ADE Jarvis features (`pot` scope) or features without a `docs/decisions/2026-12-25-coca-ade-architecture.md` or `ROADMAP.md` rationale.
