# Coca Project Rules

Headless daemon + web workbench for [Pi](https://pi.dev) hosted on `@earendil-works/pi-durable@1.10.0` (formerly OpenPi; zero Electron).
Read `ROADMAP.md`, `STATUS.md`, `docs/decisions/2026-12-25-coca-ade-architecture.md`, `docs/plans/2026-12-25-coca-ade-roadmap.md`, `docs/development/prWorkflow.md`, and `docs/development/agentReference.md` on demand for product architecture, phased roadmap, Pi concepts, E2E policy, and release steps.

## Architecture & Authority

- **Renderer is render-only** (`src/`, SolidJS + TypeScript + Vite + Tailwind + `@pierre/diffs`): renders state and collects intent only — zero filesystem, shell, processes, patches, Git mutations, SQLite, secrets, or Pi imports. Served over HTTP by `daemon/webUi.ts` (dev proxy via `vite.config.ts`).
- **Node host owns runtime authority (`server/` + `daemon/`):** `coca` CLI (`daemon/cli/`), standalone daemon (`daemon/runtime.ts`), HTTP/SSE/WS server (`server/remote/`), `MultiDurableHarness` (`server/pi/durable/`), PTY (`xterm.js` + `@lydell/node-pty`), out-of-band permission/review gates (`openpi.policy`), **all Git mutations** (explicit paths only — never `git add .` / `-A`), unified `openpi.sqlite` (`node:sqlite` via `@earendil-works/chord/sqlite/node`, zero `better-sqlite3`), and AES-256-GCM encrypted credentials (`COCA_KEY_FILE` / `COCA_MASTER_KEY`, fallback `OPENPI_*`).
- **Default data directory:** `~/.coca` (POSIX) and `%APPDATA%\Coca` (Windows). Active + legacy roots (`~/.coca`, `~/.openpi-daemon`, legacy OS-default `OpenPi`) are hard-protected in both `protectedPaths.ts` policy rules and OS sandboxes (`macosSandbox.ts`, `linuxSandbox.ts`).
- **Pi durable owns agent semantics:** models (`@earendil-works/pi-ai`), schema (`@earendil-works/pi-schema`), MCP (`@earendil-works/pi-mcp`), env (`@earendil-works/pi-env`), codemode (`@earendil-works/pi-codemode`), session tree, compaction, message queues, and events. Zero `pi-coding-agent` / `pi-tui` / `electron*` imports (enforced by `tests/durableConfinement.test.ts` and `scripts/build-daemon.mjs`).
- **Built-in tools:** keep Pi minimal. Register no custom built-in tools except approved first-party `coca.*` (and legacy `openpi.*`) durable extensions surfacing Coca-owned surfaces (each requires a decision doc, privileged work in `server/`, and `deferred` tools unless a decision doc records why direct availability is required).
- **Remote access:** Cloudflare Tunnel (`cloudflared`) + Cloudflare Access + custom domain (no Tailscale/VPN assumption). Untrusted browser/mobile clients never run the agent.

## Security Boundaries (mandatory)

- Authenticate every HTTP/SSE/WS endpoint; enforce `Host` / `Origin` / `Sec-Fetch-Site` checks, fail-closed `401`/`403`, and `HttpOnly; SameSite=Strict` cookies for file/export routes.
- Strict CSP (`default-src 'none'`, `manifest-src 'self'`, `frame-ancestors 'none'`, no remote content by default) kept in sync across `index.html` and `daemon/webUi.ts`.
- Never follow symlinks on secret, key, config, DB, backup, migration, or unit-file reads/writes (`lstatSync` + `O_NOFOLLOW` + `fstatSync` `dev`/`ino` checks, `0700` dirs / `0600` files).
- Scrub `COCA_*`, `OPENPI_*`, `CREDENTIALS_DIRECTORY`, and secret-named env vars from agent `bash`, MCP servers, and PTYs (`server/services/envScrub.ts`). Erase `COCA_MASTER_KEY`/`OPENPI_MASTER_KEY` and `COCA_BACKUP_PASSPHRASE`/`OPENPI_BACKUP_PASSPHRASE` unconditionally on read.

## Development Principles

1. **SDK/durable first.** Use `@earendil-works/pi-durable` and `@earendil-works/pi-*` primitives before writing custom logic.
2. **Small verified slices.** One vertical slice per PR; verify with `npm run format`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, and `npm run smoke:daemon`.
3. **Zod at every IPC/HTTP/JSON boundary; TypeScript at every contract.**
4. **Permission before mutation.** Out-of-band policy lives in `server/` (`ToolTask.beforeTool` + durable `parkAtGate`), not in renderer or prompt prose.
5. **Human is the quality gate.** Favor inspectability, mechanical proof, and review clarity over speculative features.
6. **File size — max 300 LOC per handwritten file.** Split into focused modules (exempt: generated files, CSS, framework contracts, `AGENTS.md`, `ROADMAP.md`, `STATUS.md`).
7. **File naming:** 1 word preferred — PascalCase components (`Sidebar.tsx`), `useX.ts` hooks, camelCase utils/types/constants, `<source>.test.ts` tests.
8. **TypeScript quality:** no `any` (`unknown` + Zod/predicates); `interface` for object shapes (`type` for unions/aliases and `defineDoc<T extends JsonObject>`); exhaustive switches with `never`; no `!` assertions; discriminated unions with `type`; `import type` for type-only imports.
9. **Issue-first PRs:** approved issue → branch from `origin/main` → tests → PR. No direct commits to `main`, no auto-merge, no AI approval in place of a human.

## What Not To Do

- Do not flatten Pi session trees into a linear chat log.
- Do not let renderer code act as patch, secret, or Git authority.
- Do not add a second agent runtime, reimplement Pi MCP/codemode/tool-search, or import `pi-coding-agent` / `better-sqlite3` / `electron*`.
- Do not silently install or enable third-party packages or untrusted project configs.
- Clean-slate pre-1.0 `openpi` → `coca` cutover is approved (`docs/decisions/2026-12-25-coca-ade-architecture.md`, `docs/plans/2026-12-25-coca-ade-roadmap.md`): legacy `openpi.*` storage/cookie/env/DB-migration compatibility shims are scheduled for removal in `PR 0b`, EXCEPT keep `OPENPI_*` env scrubbing (`server/services/envScrub.ts`) and legacy data roots (`knownProtectedDataRoots`) hard-protected while old directories may remain on disk.
- Do not add features without a `ROADMAP.md` or `docs/decisions/2026-12-25-coca-ade-architecture.md` rationale.
