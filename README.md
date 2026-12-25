# Coca

Zero-Electron headless daemon and web workbench (**ADE — Agentic Development Environment**) for the [Pi coding agent](https://pi.dev), built natively on `@earendil-works/pi-durable`.

[![CI](https://github.com/heyhuynhgiabuu/openpi/actions/workflows/ci.yml/badge.svg)](https://github.com/heyhuynhgiabuu/openpi/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/heyhuynhgiabuu/openpi?include_prereleases&label=release)](https://github.com/heyhuynhgiabuu/openpi/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Coca runs as a standalone Node daemon (`daemon/` + `server/`) serving a render-only SolidJS web workbench (`src/`) for 24/7 coding work — locally on loopback or privately behind Cloudflare Tunnel + Cloudflare Access. It is not a second agent runtime; agent semantics, session trees, compaction, queues, MCP, and codemode stay inside `@earendil-works/pi-durable` and `@earendil-works/pi-env`.

## Docs

- [`AGENTS.md`](AGENTS.md) — project rules and mandatory security boundaries
- [`docs/decisions/2026-12-25-coca-ade-architecture.md`](docs/decisions/2026-12-25-coca-ade-architecture.md) — target ADE architecture, UX split, security model, and `openpi` → `coca` cutover
- [`docs/plans/2026-12-25-coca-ade-roadmap.md`](docs/plans/2026-12-25-coca-ade-roadmap.md) — ordered implementation roadmap (`PR 0a` → `Phase 3`)
- [`STATUS.md`](STATUS.md) — current release surface and test posture
- [`docs/guides/cloudflare-access.md`](docs/guides/cloudflare-access.md) — running behind `cloudflared` (`--protocol http2`) + Cloudflare Access

## What's shipped (v0.13.0)

- **Durable multi-session host** — `MultiDurableHarness` on `@earendil-works/pi-durable@1.10.0` over unified SQLite (`node:sqlite`, zero `better-sqlite3`), crash-resumable runs, session tree/fork (`/map`), SQLite FTS5 session recall (`coca.search`), Orchestrator plan/execute mode, and subagents v2 (`context: 'fork'` + JSON Schema output).
- **Review & source control** — `@pierre/diffs` split diff viewer, `Git changes` and `Last turn changes` review with hunk-level keep/revert and inline line comments, and host-owned explicit-path staging/commits.
- **Out-of-band permissions & OS sandboxing** — `Strict` / `Scoped` / `YOLO` modes, durable `parkAtGate` approvals surviving restart, macOS Seatbelt + opt-in `strictHomeReads`, Linux `bwrap`, opt-in DNS-pinned HTTP/CONNECT egress proxy, and AES-256-GCM encrypted credentials.
- **Interactive workbench surfaces** — multi-tab PTY terminal (`xterm.js` + `@lydell/node-pty`), persisted sandboxed HTML artifacts (`coca.artifact`), universal conversation attachments, Command Palette (`⇧⌘P`), and Skills/Prompts/Themes/MCP manager with OAuth.
- **Remote workflows** — SSH remote workspaces via `@earendil-works/pi-env` (remote execution, terminal, file tree, read-only Git inspection) and private remote access behind Cloudflare Tunnel + RS256 Cloudflare Access JWT verification.

## Architecture boundaries

1. **Renderer is render-only (`src/`).** Displays state and collects intent only — zero filesystem, shell, processes, patches, Git mutations, SQLite, secrets, or Pi imports.
2. **Node host owns runtime authority (`daemon/` + `server/`).** Owns HTTP/SSE/WS endpoints, Zod validation, `MultiDurableHarness`, PTY lifecycle, Git mutations, unified SQLite, OS sandboxes, and encrypted credentials.
3. **Pi durable owns agent semantics.** Models, schema, MCP, env, codemode, session trees, compaction, and message queues stay in `@earendil-works/pi-*` (zero `pi-coding-agent`, `pi-tui`, or `electron*`).

## Quick start (from source)

Requirements: Node.js `>=22.19.0 <25` and npm.

```bash
git clone https://github.com/heyhuynhgiabuu/openpi.git
cd openpi
npm ci
npm run build
```

**Local dev mode (two terminals):**

```bash
npm run dev:daemon   # builds & starts headless daemon on 127.0.0.1:8787 with a pairing code
npm run dev          # starts Vite workbench with loopback /api proxy
```

**Headless OS service setup:**

```bash
npm run cli:install                  # optional: installs local `coca` CLI shim
coca key init
coca config set keyFile "$HOME/.coca/master.key"
coca config set controlEnabled true  # omit for monitoring-only mode (prompts disabled)
coca auth set-key <provider>         # reads API key from stdin
coca workspace add /path/to/repo
coca service install
coca pair --qr
coca doctor
```

*(Without `npm run cli:install`, invoke `node out/cli/index.js <command>` instead of `coca`.)*

## Verification & development

```bash
npm run format        # oxfmt formatting
npm run lint          # oxlint + oxfmt --check
npm run typecheck     # TypeScript strict check
npm test              # Vitest suite
npm run build         # Vite web workbench + esbuild daemon bundle
npm run smoke:daemon  # build + headless daemon smoke check
npm run test:e2e      # build + Playwright Chromium E2E tests
```

## Releases

Tagged `v*` pushes run `.github/workflows/release.yml` and publish SHA-256 checksummed `coca-<version>-<target>.tar.gz` archives across macOS, Linux, and Windows.

```bash
npm run release:patch -- --notes "Short release note"
npm run release:minor -- --notes "Short release note"
npm run release:prerelease -- --preid beta --notes-file /tmp/coca-release-notes.md
git push origin main --follow-tags
```

`CHANGELOG.md` is the release-note source of truth.

## Contributing & License

See [`docs/development/prWorkflow.md`](docs/development/prWorkflow.md) for the issue-first PR workflow and review gates. MIT — see [`LICENSE`](LICENSE).
