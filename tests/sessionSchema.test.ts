import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runMigrations } from '../server/session/sessionMigration'
import { NOTIFICATION_COLUMNS } from './helpers/notificationSchema'
import { addedColumn, schemaProbe } from './helpers/sessionDb'
import {
  COLUMN_DEFAULTS,
  COLUMN_TYPES,
  ENTRY_COLUMNS,
  EXPECTED_INDEXES,
  NOT_NULL_COLUMNS,
  PREF_COLUMNS,
  PRIMARY_KEYS,
  REMOTE_TARGET_COLUMNS,
  SESSIONS_COLUMNS,
  WORKSPACE_COLUMNS,
} from './helpers/sessionSchema'

/**
 * The shape of the session index schema, pinned as literals. A missing column
 * fails the store's first query ("no such column"), a wrong default silently
 * changes stored numbers, and a unique index where none is declared breaks the
 * second insert in a workspace.
 */

let db: SqliteDatabase

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  await runMigrations(db)
})

afterEach(async () => {
  await db.close()
})

/** `"sessions.cost"` → `['sessions', 'cost']`. */
function tableAndColumn(key: string): [string, string] {
  const [table = '', column = ''] = key.split('.')
  return [table, column]
}

describe('session index schema', () => {
  it('creates every table the index store uses', async () => {
    const { rows } = schemaProbe(db)
    const names = (
      await rows<{ name: string }>(
        "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name"
      )
    ).map((row) => row.name)
    expect(names).toEqual([
      'agent_review_changes',
      'conversation_artifacts',
      'dev_previews',
      'file_sessions',
      'gondolin_secrets',
      'notification_events',
      'permission_rules',
      'prefs',
      'push_subscriptions',
      'push_vapid_keys',
      'remote_targets',
      'review_seen_state',
      'session_entries',
      'session_search_fts',
      'session_search_fts_config',
      'session_search_fts_content',
      'session_search_fts_data',
      'session_search_fts_docsize',
      'session_search_fts_idx',
      'session_search_state',
      'session_worktrees',
      'sessions',
      'workspaces',
    ])
  })

  it('gives every table the columns the store reads and writes', async () => {
    const { columnNames } = schemaProbe(db)
    expect(await columnNames('sessions')).toEqual(SESSIONS_COLUMNS)
    expect(await columnNames('session_entries')).toEqual(ENTRY_COLUMNS)
    expect(await columnNames('workspaces')).toEqual(WORKSPACE_COLUMNS)
    expect(await columnNames('remote_targets')).toEqual(REMOTE_TARGET_COLUMNS)
    expect(await columnNames('prefs')).toEqual(PREF_COLUMNS)
    expect(await columnNames('notification_events')).toEqual(NOTIFICATION_COLUMNS)
  })

  it('stores every column with its declared type', async () => {
    const { columnInfo } = schemaProbe(db)
    for (const [key, type] of Object.entries(COLUMN_TYPES)) {
      const [table, column] = tableAndColumn(key)
      const info = (await columnInfo(table)).find((candidate) => candidate.name === column)
      // SQLite reports declared type names in its own case, e.g. REAL.
      expect(info?.type.toLowerCase(), key).toBe(type)
    }
    // Every real column is covered, so a new column cannot slip in unpinned.
    for (const table of [
      'sessions',
      'session_entries',
      'workspaces',
      'remote_targets',
      'prefs',
      'notification_events',
    ]) {
      const covered = Object.keys(COLUMN_TYPES)
        .filter((key) => key.startsWith(`${table}.`))
        .map((key) => tableAndColumn(key)[1])
      expect(covered.sort(), table).toEqual(
        (await columnInfo(table)).map((column) => column.name).sort()
      )
    }
  })

  it('rejects null in every column that declares not null', async () => {
    const { notNullColumns } = schemaProbe(db)
    for (const [table, columns] of NOT_NULL_COLUMNS) {
      expect(await notNullColumns(table), table).toEqual(columns)
    }
  })

  it('declares the default for every column', async () => {
    const { defaultOf } = schemaProbe(db)
    for (const [key, value] of Object.entries(COLUMN_DEFAULTS)) {
      const [table, column] = tableAndColumn(key)
      expect(await defaultOf(table, column), key).toBe(value)
    }
  })

  it('keys every table by its declared primary key', async () => {
    const { primaryKey } = schemaProbe(db)
    for (const [table, columns] of PRIMARY_KEYS) {
      expect(await primaryKey(table), table).toEqual(columns)
    }
  })

  it('creates the lookup indexes on the columns they speed up', async () => {
    const { rows, indexColumns, indexList } = schemaProbe(db)
    for (const [name, table, columns, unique] of EXPECTED_INDEXES) {
      expect(await indexColumns(name), name).toEqual(columns)
      const listed = (await indexList(table)).find((row) => row.name === name)
      expect(listed, name).toBeDefined()
      expect(listed?.unique, name).toBe(unique ? 1 : 0)
    }
    const all = (
      await rows<{ name: string }>(
        "select name from sqlite_master where type = 'index' and name like 'idx_%' order by name"
      )
    ).map((row) => row.name)
    expect(all).toEqual(EXPECTED_INDEXES.map(([name]) => name).sort())
  })
})
