import type { SqliteDatabase, SqliteExecutor } from '@earendil-works/chord/sqlite'
import {
  notificationKindSchema,
  type NotificationItem,
  type NotificationKind,
  type NotificationSnapshot,
} from '../../src/lib/ipc'
import { truncate } from './sessionEntryUtils'

/**
 * notificationStore.ts — SQLite CRUD for the persisted notifications inbox.
 * The table is capped at the newest 200 rows: enough history to review what
 * happened while keeping every live snapshot small enough to push over IPC.
 */
export const NOTIFICATION_FEED_LIMIT = 200

const TEXT_LIMIT = 200

export interface NotificationInput {
  conversationId: number
  sessionPath: string
  kind: NotificationKind
  title: string
  reason?: string | null
  snippet: string
  createdAt?: string
}

export interface NotificationStoreOptions {
  readonly registeredWorkspacesOnly?: boolean
}

export interface NotificationStore {
  /** Insert a row, replacing the existing unread row for the same session+kind. */
  insert(input: NotificationInput): Promise<NotificationItem>
  list(): Promise<NotificationItem[]>
  unreadCount(): Promise<number>
  markRead(ids: readonly number[]): Promise<number>
  markAllRead(): Promise<number>
  deleteBySessionPaths(paths: readonly string[]): Promise<number>
  snapshot(): Promise<NotificationSnapshot>
}

interface RawNotificationRow {
  id: number
  conversation_id: number
  session_path: string
  kind: string
  title: string
  reason: string | null
  snippet: string
  created_at: string
  read_at: string | null
}

const bounded = (value: string): string => truncate(value, TEXT_LIMIT)

function rowToItem(row: RawNotificationRow): NotificationItem {
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    sessionPath: row.session_path,
    kind: notificationKindSchema.parse(row.kind),
    title: row.title,
    reason: row.reason,
    snippet: row.snippet,
    createdAt: row.created_at,
    readAt: row.read_at,
  }
}

function validated(input: NotificationInput): Required<NotificationInput> {
  if (!notificationKindSchema.safeParse(input.kind).success) {
    throw new Error(`Invalid notification kind: ${String(input.kind)}`)
  }
  if (!Number.isInteger(input.conversationId)) {
    throw new Error('Notification conversationId must be an integer')
  }
  if (!input.sessionPath.trim()) throw new Error('Notification sessionPath is required')
  return {
    conversationId: input.conversationId,
    sessionPath: input.sessionPath,
    kind: input.kind,
    title: bounded(input.title),
    reason: input.reason == null ? null : bounded(input.reason),
    snippet: bounded(input.snippet),
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
}

function validIds(ids: readonly number[]): number[] {
  const unique = [...new Set(ids)]
  if (unique.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new Error('Notification ids must be positive integers')
  }
  return unique
}

const placeholders = (count: number): string => Array.from({ length: count }, () => '?').join(',')

async function readRow(db: SqliteExecutor, id: number): Promise<NotificationItem> {
  const row = await db.get<RawNotificationRow>('select * from notification_events where id = ?', id)
  if (!row) throw new Error(`Notification row ${id} disappeared`)
  return rowToItem(row)
}

async function pruneToFeedLimit(tx: SqliteExecutor): Promise<void> {
  await tx.run(
    `delete from notification_events
     where id not in (
       select id from notification_events
       order by created_at desc, id desc
       limit ${NOTIFICATION_FEED_LIMIT}
     )`
  )
}

/** Delete rows through a caller-supplied executor so lifecycle IPC can join one sqlite transaction. */
export async function deleteNotificationRowsBySessionPaths(
  db: SqliteExecutor,
  rawPaths: readonly string[]
): Promise<number> {
  const paths = [...new Set(rawPaths.filter((path) => path.trim().length > 0))]
  if (paths.length === 0) return 0
  return db.runCounted(
    `delete from notification_events where session_path in (${placeholders(paths.length)})`,
    ...paths
  )
}

const REGISTERED_WORKSPACE_CLAUSE =
  'exists (select 1 from sessions s join workspaces w on w.path = s.workspace_path where s.path = notification_events.session_path and w.last_opened_at is not null)'

export function createNotificationStore(
  db: SqliteDatabase,
  options?: NotificationStoreOptions
): NotificationStore {
  const regOnly = options?.registeredWorkspacesOnly === true
  const regWhere = regOnly ? `where ${REGISTERED_WORKSPACE_CLAUSE}` : ''
  const regAnd = regOnly ? `and ${REGISTERED_WORKSPACE_CLAUSE}` : ''
  const store: NotificationStore = {
    async insert(rawInput) {
      const input = validated(rawInput)
      return db.transaction(async (tx) => {
        const existing = await tx.get<{ id: number }>(
          `select id from notification_events
           where session_path = ? and kind = ? and read_at is null
           order by id desc limit 1`,
          input.sessionPath,
          input.kind
        )
        if (existing) {
          await tx.run(
            `update notification_events
             set conversation_id = ?, title = ?, reason = ?, snippet = ?, created_at = ?
             where id = ?`,
            input.conversationId,
            input.title,
            input.reason,
            input.snippet,
            input.createdAt,
            Number(existing.id)
          )
          await pruneToFeedLimit(tx)
          return readRow(tx, Number(existing.id))
        }
        await tx.run(
          `insert into notification_events(
             conversation_id, session_path, kind, title, reason, snippet, created_at, read_at
           ) values (?, ?, ?, ?, ?, ?, ?, null)`,
          input.conversationId,
          input.sessionPath,
          input.kind,
          input.title,
          input.reason,
          input.snippet,
          input.createdAt
        )
        const inserted = await tx.get<{ id: number }>(
          `select id from notification_events
           where session_path = ? and kind = ? and read_at is null
           order by id desc limit 1`,
          input.sessionPath,
          input.kind
        )
        if (!inserted) throw new Error('Notification insert did not produce a row')
        await pruneToFeedLimit(tx)
        return readRow(tx, Number(inserted.id))
      })
    },

    async list() {
      const rows = await db.all<RawNotificationRow>(
        `select * from notification_events ${regWhere}
         order by created_at desc, id desc
         limit ${NOTIFICATION_FEED_LIMIT}`
      )
      return rows.map(rowToItem)
    },

    async unreadCount() {
      const row = await db.get<{ count: number }>(
        `select count(*) as count from notification_events where read_at is null ${regAnd}`
      )
      return Number(row?.count ?? 0)
    },

    async markRead(rawIds) {
      const ids = validIds(rawIds)
      if (ids.length === 0) return 0
      return db.runCounted(
        `update notification_events
         set read_at = ?
         where read_at is null ${regAnd} and id in (${placeholders(ids.length)})`,
        new Date().toISOString(),
        ...ids
      )
    },

    async markAllRead() {
      return db.runCounted(
        `update notification_events set read_at = ? where read_at is null ${regAnd}`,
        new Date().toISOString()
      )
    },

    deleteBySessionPaths(rawPaths) {
      return deleteNotificationRowsBySessionPaths(db, rawPaths)
    },

    async snapshot() {
      const [items, unreadCount] = await Promise.all([store.list(), store.unreadCount()])
      return { items, unreadCount }
    },
  }
  return store
}
