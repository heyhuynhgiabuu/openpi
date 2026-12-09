import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ADDITIVE_COLUMNS, runMigrations } from '../electron/session/sessionMigration'
import { addedColumn, schemaProbe } from './helpers/sessionDb'
import {
  ENTRY_COLUMNS,
  NOT_NULL_COLUMNS,
  PREF_COLUMNS,
  SESSIONS_COLUMNS,
  WORKSPACE_COLUMNS,
  expectedDefault,
  expectedType as expectedType_,
} from './helpers/sessionSchema'
import { LEGACY_SCHEMA_SQL } from './helpers/sqliteShim'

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

  it('upgrades a database from the first beta schema', async () => {
    // The frozen `f900049` schema is the oldest a user can still have. Migrating
    // it must produce exactly the current schema — this is what catches a column
    // added to the create-table statements but forgotten in ADDITIVE_COLUMNS.
    await db.exec(LEGACY_SCHEMA_SQL)
    const { columnNames, defaultOf, notNullColumns } = schemaProbe(db)
    // The frozen baseline must stay faithful to f900049, defaults included.
    expect(await defaultOf('sessions', 'entry_count')).toBe('0')
    expect(await defaultOf('sessions', 'all_messages_text')).toBe("''")
    expect(await defaultOf('sessions', 'cost')).toBe('0')
    expect(await defaultOf('sessions', 'last_model')).toBe("''")
    expect(await defaultOf('session_entries', 'parent_id')).toBeNull()
    expect(await columnNames('sessions')).toHaveLength(20)
    expect(await columnNames('session_entries')).toHaveLength(5)

    await runMigrations(db)

    expect(await columnNames('sessions')).toEqual(SESSIONS_COLUMNS)
    expect(await columnNames('session_entries')).toEqual(ENTRY_COLUMNS)
    expect(await columnNames('workspaces')).toEqual(WORKSPACE_COLUMNS)
    expect(await columnNames('prefs')).toEqual(PREF_COLUMNS)
    for (const [table, columns] of NOT_NULL_COLUMNS) {
      expect(await notNullColumns(table), table).toEqual(columns)
    }
  })

  it('keeps rows from the first beta schema and fills the new columns', async () => {
    await db.exec(LEGACY_SCHEMA_SQL)
    const { first } = schemaProbe(db)
    await db.run(
      'insert into workspaces (path, display_name, last_opened_at) values (?, ?, ?)',
      '/work',
      'work',
      '2026-01-01'
    )
    await db.run(
      `insert into sessions (path, session_id, cwd, workspace_path, title, created_at, updated_at, entry_count)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
      '/sessions/a.jsonl',
      'sid-1',
      '/work',
      '/work',
      'a',
      'x',
      'x',
      3
    )
    await db.run(
      'insert into session_entries (session_path, entry_id, type, timestamp) values (?, ?, ?, ?)',
      '/sessions/a.jsonl',
      'e1',
      'message',
      'x'
    )

    await runMigrations(db)

    const session = await first<{
      title: string
      entry_count: number
      usage_index_version: number
    }>('select * from sessions where path = ?', '/sessions/a.jsonl')
    expect(session?.title).toBe('a')
    expect(session?.entry_count).toBe(3)
    expect(session?.usage_index_version).toBe(0)
    const entry = await first<{ entry_id: string; total_tokens: number; provider: string }>(
      'select * from session_entries where entry_id = ?',
      'e1'
    )
    expect(entry?.entry_id).toBe('e1')
    expect(entry?.total_tokens).toBe(0)
    expect(entry?.provider).toBe('')
  })

  it('restores every additive column on a database that lacks it', async () => {
    await runMigrations(db)
    const { columnInfo, columnNames, defaultOf, first, insertSession } = schemaProbe(db)
    await insertSession()

    // Drop indexes referencing additive columns so SQLite permits dropping those columns.
    await db.exec(`
      drop index if exists idx_sessions_durable_conv;
      drop index if exists idx_sessions_root_conv;
      drop index if exists idx_sessions_owner_task;
    `)

    for (const [table, clause] of ADDITIVE_COLUMNS) {
      const column = addedColumn(clause)
      await db.exec(`alter table ${table} drop column ${column}`)
      expect(await columnNames(table)).not.toContain(column)
    }

    await runMigrations(db)

    for (const [table, clause] of ADDITIVE_COLUMNS) {
      const column = addedColumn(clause)
      expect(await columnNames(table)).toContain(column)
      // The clause itself decides the type and default an older row gets, so a
      // changed clause is a silent data change even though the column exists.
      expect(await defaultOf(table, column), `${table}.${column}`).toBe(
        expectedDefault(`${table}.${column}`)
      )
      const expectedType = expectedType_(`${table}.${column}`)
      if (expectedType) {
        const info = (await columnInfo(table)).find((candidate) => candidate.name === column)
        expect(info?.type.toLowerCase(), `${table}.${column}`).toBe(expectedType)
      }
    }
    // The row that predates the migration survived and took the defaults.
    const row = await first<{ title: string; last_model: string; usage_index_version: number }>(
      'select * from sessions where path = ?',
      '/sessions/a.jsonl'
    )
    expect(row?.title).toBe('a')
    expect(row?.last_model).toBe('')
    expect(row?.usage_index_version).toBe(0)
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
