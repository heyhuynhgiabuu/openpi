import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runMigrations } from '../server/session/sessionMigration'
import { schemaProbe } from './helpers/sessionDb'
import { ENTRY_COLUMNS } from './helpers/sessionSchema'

/**
 * The migrations open the index store on every launch, so they have to be
 * additive and idempotent: a database written by an older build must gain every
 * column the current schema expects, and no row may be lost.
 */

let db: SqliteDatabase

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
})

afterEach(async () => {
  await db.close()
})

describe('runMigrations — fresh database', () => {
  it('defaults a new session to zero usage and no model', async () => {
    await runMigrations(db)
    const { first, insertSession } = schemaProbe(db)
    await insertSession()
    const row = await first<{
      message_count: number
      first_message: string
      cost: number
      input_tokens: number
      last_model: string
      file_mtime: number
      usage_index_version: number
      parent_session_path: string | null
    }>('select * from sessions where path = ?', '/sessions/a.jsonl')
    expect(row?.message_count).toBe(0)
    expect(row?.first_message).toBe('')
    expect(row?.cost).toBe(0)
    expect(row?.input_tokens).toBe(0)
    expect(row?.last_model).toBe('')
    expect(row?.file_mtime).toBe(0)
    // Zero means "usage has not been computed for this row yet", which is what
    // makes the index recompute totals for a database written by an older build.
    expect(row?.usage_index_version).toBe(0)
    expect(row?.parent_session_path).toBeNull()
  })

  it('rejects a session without the required columns', async () => {
    await runMigrations(db)
    await expect(
      db.run(
        'insert into sessions (path, title, created_at, updated_at) values (?, ?, ?, ?)',
        '/sessions/b.jsonl',
        'b',
        'x',
        'x'
      )
    ).rejects.toThrow(/not null/i)
  })

  it('enforces one entry per session and entry id', async () => {
    await runMigrations(db)
    const { insertSession, insertEntry } = schemaProbe(db)
    await insertSession()
    await insertEntry('e1')
    await expect(insertEntry('e1')).rejects.toThrow(/unique|primary key/i)
  })

  it('refuses a session whose workspace is missing', async () => {
    await runMigrations(db)
    await db.exec('PRAGMA foreign_keys = ON')
    await expect(
      db.run(
        `insert into sessions (path, session_id, cwd, workspace_path, title, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?)`,
        '/sessions/x.jsonl',
        'sid-x',
        '/other',
        '/other',
        'x',
        'x',
        'x'
      )
    ).rejects.toThrow(/foreign key/i)
  })

  it('cascades entry deletes when a session is removed', async () => {
    await runMigrations(db)
    await db.exec('PRAGMA foreign_keys = ON')
    const { first, insertSession, insertEntry } = schemaProbe(db)
    await insertSession()
    await insertEntry('e1')
    await db.run('delete from sessions where path = ?', '/sessions/a.jsonl')
    expect((await first<{ n: number }>('select count(*) as n from session_entries'))?.n).toBe(0)
  })

  it('stores preferences as key/value rows', async () => {
    await runMigrations(db)
    const { first } = schemaProbe(db)
    await db.run('insert into prefs (key, value) values (?, ?)', 'theme', 'dark')
    expect(
      (await first<{ value: string }>('select value from prefs where key = ?', 'theme'))?.value
    ).toBe('dark')
  })
})

describe('runMigrations — existing database', () => {
  it('is idempotent', async () => {
    await runMigrations(db)
    const { columnNames } = schemaProbe(db)
    const before = await columnNames('sessions')
    expect(before).toHaveLength(28)
    await expect(runMigrations(db)).resolves.toBeUndefined()
    expect(await columnNames('sessions')).toEqual(before)
    expect(await columnNames('session_entries')).toEqual(ENTRY_COLUMNS)
  })

  it('keeps existing values when it re-runs', async () => {
    await runMigrations(db)
    const { first, insertSession } = schemaProbe(db)
    await insertSession()
    await db.run(
      'update sessions set message_count = 7, last_model = ?, usage_index_version = 4 where path = ?',
      'gpt-5',
      '/sessions/a.jsonl'
    )

    await runMigrations(db)

    const row = await first<{
      message_count: number
      last_model: string
      usage_index_version: number
    }>('select * from sessions where path = ?', '/sessions/a.jsonl')
    expect(row?.message_count).toBe(7)
    expect(row?.last_model).toBe('gpt-5')
    expect(row?.usage_index_version).toBe(4)
  })

  it('leaves an already-set workspace trust timestamp alone', async () => {
    await runMigrations(db)
    const { first } = schemaProbe(db)
    await db.run(
      'insert into workspaces (path, display_name, last_opened_at) values (?, ?, ?)',
      '/work',
      'work',
      null
    )
    await db.run('update workspaces set trusted_at = ? where path = ?', '2026-01-02', '/work')

    await runMigrations(db)

    expect(
      (
        await first<{ trusted_at: string }>(
          'select trusted_at from workspaces where path = ?',
          '/work'
        )
      )?.trusted_at
    ).toBe('2026-01-02')
  })
})
