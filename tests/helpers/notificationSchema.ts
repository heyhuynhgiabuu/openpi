/** Literal schema pins for the persisted notifications inbox table. */

export const NOTIFICATION_COLUMNS = [
  'id',
  'conversation_id',
  'session_path',
  'kind',
  'title',
  'reason',
  'snippet',
  'created_at',
  'read_at',
]

export const NOTIFICATION_COLUMN_TYPES = {
  'notification_events.id': 'integer',
  'notification_events.conversation_id': 'integer',
  'notification_events.session_path': 'text',
  'notification_events.kind': 'text',
  'notification_events.title': 'text',
  'notification_events.reason': 'text',
  'notification_events.snippet': 'text',
  'notification_events.created_at': 'text',
  'notification_events.read_at': 'text',
}

export const NOTIFICATION_NOT_NULL = [
  'conversation_id',
  'session_path',
  'kind',
  'title',
  'snippet',
  'created_at',
]

export const NOTIFICATION_COLUMN_DEFAULTS = {
  'notification_events.id': null,
  'notification_events.conversation_id': null,
  'notification_events.session_path': null,
  'notification_events.kind': null,
  'notification_events.title': null,
  'notification_events.reason': null,
  'notification_events.snippet': null,
  'notification_events.created_at': null,
  'notification_events.read_at': null,
}

export const NOTIFICATION_INDEXES: Array<[string, string, string[], boolean]> = [
  ['idx_notification_events_created', 'notification_events', ['created_at', 'id'], false],
  ['idx_notification_events_unread', 'notification_events', ['session_path', 'kind'], true],
]
