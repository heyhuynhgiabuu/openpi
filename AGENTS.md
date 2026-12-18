# OpenPi Project Rules

Desktop workbench for [Pi](https://pi.dev) hosted on `@earendil-works/pi-durable@1.10.0`.
Read `ROADMAP.md`, `STATUS.md`, `docs/development/prWorkflow.md`, and `docs/development/agentReference.md` on demand for product history, Pi concepts, E2E policy, and release steps.

## Architecture & Authority

- **Renderer is render-only** (SolidJS + TypeScript + Vite + Tailwind + `@pierre/diffs`): renders state and collects intent only — zero filesystem, shell, processes, patches, Git mutations, SQLite, secrets, or Pi imports.
- **Electron main owns desktop authority:** window lifecycle, sender-validated Zod IPC, `MultiDurableHarness` (`electron/pi/durable/`), PTY (`xterm.js` + `node-pty`), out-of-band permission/review gates (`openpi.policy`), **all Git mutations** (explicit paths only — never `git add .` / `-A`), unified `openpi.sqlite` (`node:sqlite` via `@earendil-works/chord/sqlite/node`, zero `better-sqlite3`), and OS keychain (`safeStorage`).
- **Pi durable owns agent semantics:** models (`@earendil-works/pi-ai`), schema (`@earendil-works/pi-schema`), MCP (`@earendil-works/pi-mcp`), env (`@earendil-works/pi-env`), codemode (`@earendil-works/pi-codemode`), session tree, compaction, message queues, and events. Zero `pi-coding-agent` / `pi-tui` imports.
- **Built-in tools:** keep Pi minimal. Register no custom built-in tools except approved first-party `openpi.*` durable extensions surfacing OpenPi-owned desktop surfaces (currently `openpi.browser`, `openpi.ask`, `openpi.subagents`, and opt-in `openpi.orchestrator`; each requires a decision doc, privileged work in Electron main, and `deferred` tools unless a decision doc records why direct availability is required).
- **Remote surfaces (Phase 9):** SSH + untrusted PWA mobile client; the phone is never the host and never runs the agent.

## Electron Security (mandatory)

`contextIsolation: true` · `nodeIntegration: false` in renderer · `sandbox: true` where practical · preload exposes only explicit typed Zod-validated APIs · validate IPC sender on every privileged handler · strict CSP · no remote content by default · no raw Node built-ins in renderer · scope-limit and document any sandbox exception.

## Development Principles

1. **SDK/durable first.** Use `@earendil-works/pi-durable` and `@earendil-works/pi-*` primitives before writing custom logic.
2. **Small verified slices.** One vertical slice per PR; verify with `npm run format`, `npm run lint`, `npm run typecheck`, `npm run build`, and `npm test`.
3. **Zod at every IPC/JSON boundary; TypeScript at every contract.**
4. **Permission before mutation.** Out-of-band policy lives in Electron main (`ToolTask.beforeTool` + durable `parkAtGate`), not in renderer or prompt prose.
5. **Human is the quality gate.** Favor inspectability, mechanical proof, and review clarity over speculative features.
6. **File size — max 300 LOC per handwritten file.** Split into focused modules (exempt: generated files, CSS, framework contracts, `AGENTS.md`, `ROADMAP.md`, `STATUS.md`).
7. **File naming:** 1 word preferred — PascalCase components (`Sidebar.tsx`), `useX.ts` hooks, camelCase utils/types/constants, `<source>.test.ts` tests.
8. **TypeScript quality:** no `any` (`unknown` + Zod/predicates); `interface` for object shapes (`type` for unions/aliases and `defineDoc<T extends JsonObject>`); exhaustive switches with `never`; no `!` assertions; discriminated unions with `type`; `import type` for type-only imports.
9. **Issue-first PRs:** approved issue → branch from `origin/main` → tests → PR. No direct commits to `main`, no auto-merge, no AI approval in place of a human.

## What Not To Do

- Do not flatten Pi session trees into a linear chat log.
- Do not let renderer code act as patch, secret, or Git authority.
- Do not add a second agent runtime, reimplement Pi MCP/codemode/tool-search, or import `pi-coding-agent` / `better-sqlite3`.
- Do not silently install or enable third-party packages or untrusted project configs.
- Do not ship `nodeIntegration: true` or disable `contextIsolation`.
- Do not add features without a `ROADMAP.md` rationale.
