import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { runMigrations } from '../electron/session/sessionMigration'

/** Older/dev databases can contain duplicate unread rows because the enforcing index could not be created. */
describe('notification_events migration recovery', () => {
  it('dedupes unread rows before creating the partial unique index, keeping the newest row', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      await db.exec(`
        create table notification_events (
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
      `)
      const insert = `
        insert into notification_events(
          conversation_id, session_path, kind, title, reason, snippet, created_at, read_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)
      `
      await db.run(
        insert,
        7,
        'durable://7',
        'finished',
        'old',
        null,
        'old',
        '2026-01-01T00:00:00.000Z',
        null
      )
      await db.run(
        insert,
        7,
        'durable://7',
        'finished',
        'new',
        null,
        'new',
        '2026-01-02T00:00:00.000Z',
        null
      )
      await db.run(
        insert,
        7,
        'durable://7',
        'finished',
        'read',
        null,
        'read',
        '2026-01-03T00:00:00.000Z',
        '2026-01-04T00:00:00.000Z'
      )
      await db.run(
        insert,
        7,
        'durable://7',
        'error',
        'error',
        'boom',
        'boom',
        '2026-01-01T00:00:00.000Z',
        null
      )

      await expect(runMigrations(db)).resolves.toBeUndefined()

      const rows = await db.all<{ id: number; title: string; read_at: string | null }>(
        `select id, title, read_at from notification_events
         where session_path = 'durable://7' and kind = 'finished' order by id`
      )
      expect(rows.map((row) => row.title)).toEqual(['new', 'read'])
      await expect(
        db.run(
          insert,
          7,
          'durable://7',
          'finished',
          'duplicate',
          null,
          'duplicate',
          '2026-01-05T00:00:00.000Z',
          null
        )
      ).rejects.toThrow(/unique/i)
    } finally {
      await db.close()
    }
  })
})
