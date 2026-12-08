# Decision: Durable-Native OpenPi Architecture (Zero `pi-coding-agent`)

**Date:** 2026-12-08  
**Status:** Approved by owner  
**Supersedes / extends:** `docs/decisions/2026-10-27-durable-runtime-remote-surfaces.md`

---

## Context

In `v0.4.0`–`v0.5.0`, OpenPi flipped its default agent runtime to `@earendil-works/pi-durable@1.8.0` while retaining `@earendil-works/pi-coding-agent@1.8.0` for the legacy SDK fallback, `ModelRuntime`, `SettingsManager`, `DefaultResourceLoader`, and continuous JSONL v3 mirroring.

Audit of both OpenPi `v0.5.0` and Earendil's own upstream Pi apps (`earendil-works/pi/apps/p4`, `apps/p2`, `pi-durable-cloudflare`) showed two decisive facts:

1. **Upstream Pi apps have zero `@earendil-works/pi-coding-agent` dependency.** `apps/p4` builds directly on `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/pi-schema`, `@earendil-works/pi-codemode`, `@earendil-works/pi-env`, and `@earendil-works/pi-images`. `pi-coding-agent` is a CLI/TUI, not a desktop app runtime.
2. **Maintaining the hybrid costs real reliability and security:**
   - Triple storage loop: per-session `durable.sqlite` → continuous JSONL export → re-indexing into a second `openpi.sqlite` (`better-sqlite3`), plus a singleton `active` session that calls `abort()` on session switches and leaves orphaned `durable.sqlite` files on delete/archive.
   - `protectedPaths.ts` claims `safeStorage` credential management, while `ModelRuntime` still writes plaintext `~/.pi/agent/auth.json`.
   - Durable `v0.5.0` lacked `AGENTS.md`/`CLAUDE.md` context loading, Codemode, HTTP MCP, `soft`/`scope` policy confirms, and partial-hunk `edit` pre-apply review even though `pi-durable@1.8.0` and `pi-mcp@1.8.0` already support them.

---

## Owner Decisions

### 1. Cut CLI TUI `.pi/extensions/*.ts`, `DefaultPackageManager`, and `@heyhuynhgiabuu/pi-task` CLI/tmux interop
- OpenPi drops third-party CLI TypeScript extension loading (`ExtensionAPI`, `jiti`), `DefaultPackageManager` (`npm:` package installs), and CLI `pi-task` file/tmux polling.
- Replaced by native `pi-durable` extensions (`CodingTools`, Codemode, MCP stdio + HTTP, tool-search, `AGENTS.md`/Skills/Prompts sections, `openpi.policy`, `openpi.review` with partial-hunk `edit` support, `openpi.agentReview`, and `openpi.subagents` using durable child conversations + `watchTaskGraph()`).
- Existing `.pi/agents/*.md` and `~/.pi/agent/agents/*.md` definitions remain supported as read-only/tool-scoped presets for `@mention`.

### 2. Move Credentials to Electron `safeStorage` with One-Way Import
- Replace `ModelRuntime` with `@earendil-works/pi-ai` `createModels()` + `builtinProviders()` + `SafeStorageCredentialStore` (`implements CredentialStore`) storing encrypted blobs in SQLite, plus a ~150-LOC Zod `CustomProviderStore` for `models.json` (literal keys and `$ENV` refs only; no `!command` shell execution).
- Provide an explicit one-way importer from `~/.pi/agent/auth.json` and environment variables. Warn users that rotating OAuth refresh tokens (e.g., `openai-codex`, `anthropic`) will invalidate CLI `pi` tokens on first refresh.

### 3. Single Unified `openpi.sqlite` (`node:sqlite`) + OpenPi-Owned `OpenPiConversationView`
- Consolidate Durable and OpenPi host tables into **one** SQLite database (`openpi.sqlite`) in Electron Main via `@earendil-works/chord/sqlite/node` (`node:sqlite`) + `SqliteStorage.open(db, { prefix: 'pi_' })`, eliminating `better-sqlite3` after verifying `node:sqlite` inside packaged Electron 45 ASAR.
- Move the single multi-conversation `Harness` into Electron Main (deleting the 18-file `sidecar*` bridge; keeping `electron/pi/durable/*` free of `electron` imports as a single-`utilityProcess` escape hatch if profiling ever requires it).
- Replace fake `AgentSessionEvent` synthesis (`liveProjection.ts`) and async JSONL history merging (`mergeHistoryPage`) with a single Main-process projector (`viewProjector.ts`) that projects Durable `ConversationView` + `TaskGraph` into an OpenPi-owned Zod contract (`OpenPiConversationView`) using `@earendil-works/chord/delta` for batched patches across Desktop IPC and Phase 9 PWA SSE.
- Keep JSONL v3 strictly for **one-time idempotent import** (preserving originals on disk) and explicit `/export-session` export.

---

## Locked `@earendil-works/*` Package Map

| Package | Role in OpenPi |
|---|---|
| `@earendil-works/pi-durable@1.8.0` | Core durable runtime (`Harness`, `CodingTools`, `/codemode`, `/tool-search`, `/storage/sqlite/node`, `/images/fit`). |
| `@earendil-works/pi-ai@1.8.0` | Direct provider/model/OAuth layer (`createModels`, `builtinProviders`, `createProvider`, `/api/*`, `/oauth`). |
| `@earendil-works/pi-schema@1.8.0` | JSON Schema builders & CSP-safe validation for Durable tools, signals, and MCP config. (Zod remains the Electron IPC/UI boundary validator.) |
| `@earendil-works/pi-mcp@1.8.0` | MCP client (`StdioTransport`, `StreamableHttpTransport`, `PipeTransport`, `/config-schema`, `/oauth`). |
| `@earendil-works/pi-env@1.8.0` | Local (`LocalExecutionEnv`) and SSH remote (`RemoteExecutionEnv`) execution environments + `openProcess`/`openTerminal`. |
| `@earendil-works/pi-codemode@1.8.0` | QuickJS worker-thread `CodemodeSandbox` backing `@earendil-works/pi-durable/codemode`. |
| `@earendil-works/pi-images` | WASM image fitting via `@earendil-works/pi-durable/images/fit`. |
| `@earendil-works/pi-telemetry@1.8.0` | Optional Stage 3 diagnostics/spans via `HarnessOptions.telemetry`. |
| `@earendil-works/chord@1.8.0` | **Primitives ONLY:** `/context`, `/watch`, `/output`, `/delta`, `/sqlite`, `/sqlite/node`, optional `/telemetry-sqlite`. **Explicitly rejected:** `/app`, `/workers`, `/http`, `/plugins`, `/surfaces`, `/web`, `/react`, `/sync`. |
| `@earendil-works/pi-coding-agent`, `pi-tui`, `pi-agent-core` | **Removed completely in Stage 4** (zero imports). |

---

## Phased Rollout

1. **Stage 1 — Durable Parity (while `sdk` opt-out remains available):**
   - `AGENTS.md`/`CLAUDE.md` context files, Durable Codemode, MCP HTTP via `pi-mcp/config-schema`, partial-hunk `edit` pre-apply review, `soft`/`scope` policy confirms, lossless JSONL v3 importer, native `openpi.subagents`, and `@earendil-works/pi-env` adapter.
2. **Stage 2 — Replace `ModelRuntime`, `SettingsManager`, `DefaultResourceLoader`:**
   - `SafeStorageCredentialStore` (+ 1-way `auth.json` import), `CustomProviderStore`, SQLite-backed settings, and pure FS Skills/Prompts/Themes/Context scanner → `electron/pi/durable/` reaches 0 imports of `pi-coding-agent`.
3. **Stage 3 — Main-Process `Harness` + Unified `openpi.sqlite` + `OpenPiConversationView`:**
   - Verify `node:sqlite` in packaged Electron 45 ASAR, unify DB, delete sidecar bridge, switch Desktop + PWA to `OpenPiConversationView`, run one-time JSONL importer.
4. **Stage 4 — Hard Cutover & Deletion:**
   - Delete legacy SDK path, `piTaskArtifacts`, `.pi/extensions/openpi-*`, `extensionCompat`, and remove `pi-coding-agent`, `pi-tui`, and `better-sqlite3` from `package.json`.

---

## Mandatory Migration Invariants

1. **Startup-only `pi_*` deletion:** `pi-durable@1.8.0` has no `deleteConversation()` API and caches `#tails`/`#documents` in memory. `DELETE_SESSIONS` aborts live tasks and soft-deletes in `sessions_index`; orphaned `pi_*` rows are purged at startup **before** `Harness.open()`.
2. **Rotating OAuth refresh warning:** Importing `~/.pi/agent/auth.json` into `safeStorage` must warn that rotating refresh tokens invalidate CLI `pi` sessions on refresh.
3. **Single `SqliteDatabase` adapter queue:** All OpenPi host table queries must execute through the same `SqliteDatabase` adapter passed to `SqliteStorage.open` — never open a second SQLite handle to `openpi.sqlite`.
4. **Subagent isolation in sidebar/usage:** Filter sidebar sessions by `owner_task_id IS NULL` and roll up usage by `root_conversation_id`.
5. **Nested tool policy coverage:** Register `policy`, `review`, and `agentReview` on `ToolTask` (`beforeTool`/`afterTool`) so nested `executeTool()` calls from Codemode are gated identically to top-level tool calls.
