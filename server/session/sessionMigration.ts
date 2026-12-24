import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

import { runSearchMigrations } from './searchMigration'
import { runArtifactMigrations } from './artifactMigration'

/**
 * Columns added to tables that predate them. Exported so a test can walk the
 * list and prove each one is restored on an older database.
 */
export const ADDITIVE_COLUMNS: Array<[string, string]> = [
  ['sessions', "add column last_model text not null default ''"],
  ['sessions', 'add column file_mtime integer not null default 0'],
  ['sessions', 'add column usage_index_version integer not null default 0'],
  ['sessions', 'add column durable_conversation_id integer'],
  ['sessions', 'add column root_conversation_id integer'],
  ['sessions', 'add column owner_task_id integer'],
  ['sessions', 'add column archived_at text'],
  ['sessions', 'add column deleted_at text'],
  ['sessions', 'add column imported_from_jsonl text'],
  ['sessions', 'add column is_branch_head integer not null default 1'],
  ['session_entries', 'add column input_tokens integer not null default 0'],
  ['session_entries', 'add column output_tokens integer not null default 0'],
  ['session_entries', 'add column cache_read_tokens integer not null default 0'],
  ['session_entries', 'add column cache_write_tokens integer not null default 0'],
  ['session_entries', 'add column total_tokens integer not null default 0'],
  ['session_entries', 'add column duration_ms integer not null default 0'],
  ['session_entries', 'add column cost real not null default 0'],
  ['session_entries', "add column model text not null default ''"],
  ['session_entries', "add column provider text not null default ''"],
  ['workspaces', 'add column trusted_at text'],
  ['workspaces', 'add column trusted_manifest_json text'],
  ['workspaces', 'add column remote_target_id text'],
  ['workspaces', 'add column remote_cwd text'],
]

export async function runMigrations(db: SqliteDatabase): Promise<void> {
  await db.exec(`
    create table if not exists workspaces (
      path text primary key,
      display_name text not null,
      last_opened_at text,
      trusted_at text,
      trusted_manifest_json text,
      remote_target_id text,
      remote_cwd text
    );

    create table if not exists remote_targets (
      id text primary key,
      label text not null,
      host text not null,
      user text,
      port integer,
      identity_file text,
      config_file text,
      login_shell integer not null default 1,
      host_key_alias text not null,
      detected_platform_json text,
      created_at text not null,
      last_connected_at text
    );

    create table if not exists sessions (
      path text primary key,
      session_id text not null,
      cwd text not null,
      workspace_path text not null,
      title text not null,
      created_at text not null,
      updated_at text not null,
      message_count integer not null default 0,
      first_message text not null default '',
      all_messages_text text not null default '',
      parent_session_path text,
      input_tokens integer not null default 0,
      output_tokens integer not null default 0,
      cache_read_tokens integer not null default 0,
      cache_write_tokens integer not null default 0,
      cost real not null default 0,
      entry_count integer not null default 0,
      branch_count integer not null default 0,
      last_model text not null default '',
      file_mtime integer not null default 0,
      usage_index_version integer not null default 0,
      durable_conversation_id integer,
      root_conversation_id integer,
      owner_task_id integer,
      archived_at text,
      deleted_at text,
      imported_from_jsonl text,
      is_branch_head integer not null default 1,
      foreign key(workspace_path) references workspaces(path)
    );

    create table if not exists session_entries (
      session_path text not null,
      entry_id text not null,
      parent_id text,
      type text not null,
      timestamp text not null,
      input_tokens integer not null default 0,
      output_tokens integer not null default 0,
      cache_read_tokens integer not null default 0,
      cache_write_tokens integer not null default 0,
      total_tokens integer not null default 0,
      duration_ms integer not null default 0,
      cost real not null default 0,
      model text not null default '',
      provider text not null default '',
      primary key(session_path, entry_id),
      foreign key(session_path) references sessions(path) on delete cascade
    );

    create index if not exists idx_sessions_workspace on sessions(workspace_path);
    create index if not exists idx_sessions_created on sessions(created_at);
    create index if not exists idx_sessions_updated on sessions(updated_at);
    create index if not exists idx_session_entries_parent on session_entries(session_path, parent_id);

    create table if not exists prefs (
      key text primary key,
      value text not null
    );

    create table if not exists session_worktrees (
      session_path text primary key,
      root_cwd text not null,
      worktree_path text not null,
      branch_name text not null,
      created_at integer not null
    );

    create table if not exists notification_events (
      id integer primary key autoincrement,
      conversation_id integer not null,
      session_path text not null,
      kind text not null,
      title text not null,
      reason text,
      snippet text not null,
      created_at text not null,
      read_at text
    );

    create index if not exists idx_notification_events_created
      on notification_events(created_at desc, id desc);

    create table if not exists permission_rules (
      id text primary key,
      scope text not null,
      category text not null,
      action text not null,
      pattern text not null,
      created_at text not null
    );

    create index if not exists idx_permission_rules_scope_cat
      on permission_rules(scope, category);
  `)

  // Deduplicate any pre-existing duplicate (scope, category, pattern) rows before enforcing uniqueness.
  await db.exec(`
    delete from permission_rules
    where exists (
      select 1 from permission_rules newer
      where newer.scope = permission_rules.scope
        and newer.category = permission_rules.category
        and newer.pattern = permission_rules.pattern
        and (
          newer.created_at > permission_rules.created_at
          or (newer.created_at = permission_rules.created_at and newer.id > permission_rules.id)
        )
    );
    create unique index if not exists idx_permission_rules_unique_key
      on permission_rules(scope, category, pattern);
  `)

  // Dev/corrupt databases may predate the partial unique index and already
  // contain duplicate unread rows. Keep the newest row per key before creating
  // the index; otherwise one bad row set makes startup migration fail hard.
  await db.exec(`
    delete from notification_events
    where read_at is null and exists (
      select 1 from notification_events newer
      where newer.session_path = notification_events.session_path
        and newer.kind = notification_events.kind
        and newer.read_at is null
        and (
          newer.created_at > notification_events.created_at
          or (newer.created_at = notification_events.created_at and newer.id > notification_events.id)
        )
    );
    create unique index if not exists idx_notification_events_unread
      on notification_events(session_path, kind) where read_at is null;
  `)

  // Additive migrations — safe to run on existing DBs.
  for (const [table, clause] of ADDITIVE_COLUMNS) {
    try {
      await db.exec(`alter table ${table} ${clause}`)
    } catch {
      // column already exists — safe to ignore
    }
  }

  // Create indexes on additive columns after alter table ensures they exist.
  await db.exec(`
    create index if not exists idx_sessions_durable_conv on sessions(durable_conversation_id);
    create index if not exists idx_sessions_root_conv on sessions(root_conversation_id);
    create index if not exists idx_sessions_owner_task on sessions(owner_task_id);
  `)
  await runSearchMigrations(db)
  await runArtifactMigrations(db)
}
