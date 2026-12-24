# SQLite FTS5 Session Search & Context Recall (`coca.search`)

- **Date:** 2026-12-24
- **Status:** Accepted (`v0.13.0` Slice 3)
- **Related:** `AGENTS.md`, `ROADMAP.md`, `server/services/unifiedDb.ts`, `server/session/sessionMigration.ts`, `server/services/durablePurge.ts`

## Context

`sessions.all_messages_text` is never populated for durable conversations (always `''`), so neither the workbench UI nor the agent can search past conversation content or pre-compaction history across sessions.

## Architecture

1. **Standalone FTS5 tables (`server/session/searchMigration.ts`):**
   - `session_search_fts` using SQLite FTS5 (`tokenize='unicode61'`) with `conversation_id`, `entry_id`, `workspace_path`, `role` `UNINDEXED`, and `title`, `content` indexed.
   - `session_search_state` stores the monotonic `last_entry_id` watermark.
   - Zero triggers or foreign keys referencing `pi_entries`, because `runMigrations(db)` executes strictly before `SqliteStorage.open()` on fresh databases.
2. **Bounded-batch indexer (`server/session/sessionSearchIndex.ts`):**
   - Reads real durable `pi_entries` in bounded batches (200 rows per transaction) through the single shared `SqliteDatabase` serial queue (Invariant #3).
   - Indexes only `user` and `assistant` text content (capped at 8 KiB per entry, stripping base64/images and giant tool logs) plus session `title`.
   - Excludes deleted conversations (`sessions.deleted_at IS NOT NULL`), subagent conversations (`owner_task_id IS NOT NULL`), `pi_documents`, and `openpi.bash` entries with `excludeFromContext: true`.
   - `buildSafeFtsQuery()` tokenizes raw user/agent input and double-quotes every literal token (capped length and token count) so FTS5 syntax characters (`"`, `*`, `:`, `-`, `NEAR`, `NOT`) cannot inject queries or throw SQL errors.
   - `purgeDeletedDurableConversations()` removes `session_search_fts` rows for purged `conversation_id`s.
3. **UI RPC & First-Party Durable Extension (`coca.search`):**
   - `sessions.searchFts` (`access: 'read'`, Zod-validated) powers workbench session content search.
   - `coca.search` exposes `session_search` and `session_read` (`deferred: true`, `callers: ['model']`).
   - `session_search` restricts recall strictly to the caller's conversation or workspace (`scope: 'conversation' | 'workspace'`; cross-workspace `scope: 'all'` is not exposed to the model) and caps hit count and snippet length to limit prompt-injection blast radius.
   - `session_read` reads bounded entry ranges (including pre-compaction history) strictly authorized for active, non-deleted, non-subagent conversations inside the caller's workspace (cross-workspace reads fail closed).
