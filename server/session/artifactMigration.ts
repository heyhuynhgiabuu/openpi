import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

/**
 * Standalone table for `coca.artifact` persisted HTML artifacts.
 * Intentionally has no FK/trigger referencing `pi_entries` because `runMigrations` executes
 * before `SqliteStorage.open()` on fresh databases.
 */
export async function runArtifactMigrations(db: SqliteDatabase): Promise<void> {
  await db.exec(`
    create table if not exists conversation_artifacts (
      id text primary key,
      conversation_id integer not null,
      title text not null,
      html text not null,
      state_json text not null default '{}',
      version integer not null default 1,
      created_at text not null,
      updated_at text not null
    );

    create index if not exists idx_conversation_artifacts_conv_updated
      on conversation_artifacts(conversation_id, updated_at desc);
  `)
}
