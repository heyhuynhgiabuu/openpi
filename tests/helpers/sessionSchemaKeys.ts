/** Primary-key and index schema pins for the session sqlite database. */
import { NOTIFICATION_INDEXES } from './notificationSchema'

export const PRIMARY_KEYS: Array<[table: string, columns: string[]]> = [
  ['sessions', ['path']],
  ['session_entries', ['session_path', 'entry_id']],
  ['workspaces', ['path']],
  ['remote_targets', ['id']],
  ['prefs', ['key']],
  ['notification_events', ['id']],
  ['permission_rules', ['id']],
  ['session_search_state', ['key']],
  ['conversation_artifacts', ['id']],
  ['file_sessions', ['token_hash']],
  ['review_seen_state', ['cwd', 'source', 'path']],
  ['agent_review_changes', ['id']],
  ['push_vapid_keys', ['id']],
  ['push_subscriptions', ['id']],
]

/** [name, table, indexed columns, unique] — a unique index here would break inserts. */
export const EXPECTED_INDEXES: Array<[string, string, string[], boolean]> = [
  ['idx_sessions_workspace', 'sessions', ['workspace_path'], false],
  ['idx_sessions_created', 'sessions', ['created_at'], false],
  ['idx_sessions_updated', 'sessions', ['updated_at'], false],
  ['idx_sessions_durable_conv', 'sessions', ['durable_conversation_id'], false],
  ['idx_sessions_root_conv', 'sessions', ['root_conversation_id'], false],
  ['idx_sessions_owner_task', 'sessions', ['owner_task_id'], false],
  ['idx_session_entries_parent', 'session_entries', ['session_path', 'parent_id'], false],
  ['idx_permission_rules_scope_cat', 'permission_rules', ['scope', 'category'], false],
  ['idx_permission_rules_unique_key', 'permission_rules', ['scope', 'category', 'pattern'], true],
  [
    'idx_conversation_artifacts_conv_updated',
    'conversation_artifacts',
    ['conversation_id', 'updated_at'],
    false,
  ],
  ['idx_file_sessions_device', 'file_sessions', ['device_id'], false],
  ['idx_file_sessions_expires', 'file_sessions', ['expires_at'], false],
  ['idx_review_seen_updated', 'review_seen_state', ['cwd', 'source', 'updated_at'], false],
  ['idx_agent_review_scope', 'agent_review_changes', ['cwd', 'session_key', 'created_at'], false],
  ['idx_push_subscriptions_device', 'push_subscriptions', ['device_id'], false],
  ...NOTIFICATION_INDEXES,
]
