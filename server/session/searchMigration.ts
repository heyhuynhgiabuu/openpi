import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

/**
 * Standalone FTS5 tables for `coca.search`.
 * Zero triggers or foreign keys referencing `pi_entries` because `runMigrations` runs strictly
 * before `SqliteStorage.open()` on fresh databases.
 */
export async function runSearchMigrations(db: SqliteDatabase): Promise<void> {
  await db.exec(`
    create virtual table if not exists session_search_fts using fts5(
      conversation_id unindexed,
      entry_id unindexed,
      workspace_path unindexed,
      role unindexed,
      title,
      content,
      tokenize='unicode61'
    );

    create table if not exists session_search_state (
      key text primary key,
      value text not null
    );
  `)
}
