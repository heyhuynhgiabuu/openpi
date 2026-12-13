import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createNotificationStore,
  NOTIFICATION_FEED_LIMIT,
  type NotificationInput,
} from '../electron/session/notificationStore'
import { runMigrations } from '../electron/session/sessionMigration'
import type { NotificationKind } from '../src/lib/ipc'
import { LEGACY_SCHEMA_SQL } from './helpers/sqliteShim'

let db: SqliteDatabase

const input = (overrides: Partial<NotificationInput> = {}): NotificationInput => ({
  conversationId: 7,
  sessionPath: 'durable://7',
  kind: 'finished',
  title: 'Release prep',
  reason: null,
  snippet: 'Done — release notes are ready.',
  createdAt: '2026-02-01T00:00:00.000Z',
  ...overrides,
})

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  await runMigrations(db)
})

afterEach(async () => {
  await db.close()
})

describe('notificationStore migration', () => {
  it('creates notification_events on a database written by the first beta schema', async () => {
    await db.close()
    db = await openNodeSqliteDatabase(':memory:')
    await db.exec(LEGACY_SCHEMA_SQL)

    await runMigrations(db)

    const store = createNotificationStore(db)
    await store.insert(input())
    expect(await store.unreadCount()).toBe(1)
    expect((await store.list())[0]?.title).toBe('Release prep')
  })
})

describe('notificationStore CRUD', () => {
  it('inserts and lists rows newest-first with their read state', async () => {
    const store = createNotificationStore(db)
    await store.insert(input({ title: 'older', createdAt: '2026-02-01T00:00:00.000Z' }))
    await store.insert(
      input({
        conversationId: 8,
        sessionPath: 'durable://8',
        title: 'newer',
        createdAt: '2026-02-01T00:01:00.000Z',
      })
    )

    const rows = await store.list()
    expect(rows.map((row) => row.title)).toEqual(['newer', 'older'])
    expect(rows[0]?.readAt).toBeNull()
    expect(rows[0]?.createdAt).toBe('2026-02-01T00:01:00.000Z')
  })

  it('bounds the feed to the documented newest rows', async () => {
    const store = createNotificationStore(db)
    for (let index = 0; index < NOTIFICATION_FEED_LIMIT + 5; index += 1) {
      await store.insert(
        input({
          conversationId: index + 1,
          sessionPath: `durable://${index + 1}`,
          title: `row ${index}`,
          createdAt: new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString(),
        })
      )
    }

    const rows = await store.list()
    expect(rows).toHaveLength(NOTIFICATION_FEED_LIMIT)
    expect(rows[0]?.title).toBe(`row ${NOTIFICATION_FEED_LIMIT + 4}`)
    expect(rows.at(-1)?.title).toBe('row 5')
    const stored = await db.get<{ count: number }>(
      'select count(*) as count from notification_events'
    )
    expect(Number(stored?.count)).toBe(NOTIFICATION_FEED_LIMIT)
  })

  it('replaces an existing unread row for the same session and kind instead of stacking', async () => {
    const store = createNotificationStore(db)
    const first = await store.insert(input({ snippet: 'first answer' }))
    const second = await store.insert(
      input({ snippet: 'second answer', createdAt: '2026-02-01T00:02:00.000Z' })
    )

    const rows = await store.list()
    expect(rows).toHaveLength(1)
    expect(second.id).toBe(first.id)
    expect(rows[0]?.snippet).toBe('second answer')
    expect(rows[0]?.createdAt).toBe('2026-02-01T00:02:00.000Z')
    expect(await store.unreadCount()).toBe(1)
  })

  it('stacks a fresh row once the prior row for that session and kind is read', async () => {
    const store = createNotificationStore(db)
    const first = await store.insert(input())
    await store.markRead([first.id])
    const second = await store.insert(
      input({ snippet: 'new finish', createdAt: '2026-02-01T00:02:00.000Z' })
    )

    expect(second.id).not.toBe(first.id)
    expect(await store.list()).toHaveLength(2)
    expect(await store.unreadCount()).toBe(1)
  })

  it('does not dedupe different kinds for one session', async () => {
    const store = createNotificationStore(db)
    await store.insert(input({ kind: 'finished' }))
    await store.insert(input({ kind: 'error', reason: 'boom', snippet: 'boom' }))
    expect(await store.list()).toHaveLength(2)
    expect(await store.unreadCount()).toBe(2)
  })

  it('marks selected rows read once and reports unread count', async () => {
    const store = createNotificationStore(db)
    const one = await store.insert(input())
    const two = await store.insert(
      input({ conversationId: 8, sessionPath: 'durable://8', kind: 'needs_input' })
    )

    expect(await store.markRead([one.id, one.id])).toBe(1)
    expect(await store.unreadCount()).toBe(1)
    expect((await store.list()).find((row) => row.id === one.id)?.readAt).not.toBeNull()
    expect((await store.list()).find((row) => row.id === two.id)?.readAt).toBeNull()
  })

  it('marks every unread row read', async () => {
    const store = createNotificationStore(db)
    await store.insert(input())
    await store.insert(input({ conversationId: 8, sessionPath: 'durable://8', kind: 'error' }))

    expect(await store.markAllRead()).toBe(2)
    expect(await store.unreadCount()).toBe(0)
    expect((await store.list()).every((row) => row.readAt !== null)).toBe(true)
  })

  it('deletes rows by session path without touching other sessions', async () => {
    const store = createNotificationStore(db)
    await store.insert(input())
    await store.insert(input({ conversationId: 8, sessionPath: 'durable://8' }))
    await store.insert(input({ conversationId: 9, sessionPath: 'durable://9' }))

    expect(await store.deleteBySessionPaths(['durable://7', 'durable://9'])).toBe(2)
    expect((await store.list()).map((row) => row.sessionPath)).toEqual(['durable://8'])
  })

  it('enforces the notification kind vocabulary in code', async () => {
    const store = createNotificationStore(db)
    // SAFETY: deliberately smuggles an invalid kind through the compile-time
    // vocabulary to prove the store enforces it at runtime too.
    const invalid = { ...input(), kind: 'surprise' as NotificationKind }
    await expect(store.insert(invalid)).rejects.toThrow(/kind/i)
  })
})
