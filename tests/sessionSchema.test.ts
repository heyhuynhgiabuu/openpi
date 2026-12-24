import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ADDITIVE_COLUMNS, runMigrations } from '../server/session/sessionMigration'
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
      'conversation_artifacts',
      'notification_events',
      'permission_rules',
      'prefs',
      'remote_targets',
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

describe('ADDITIVE_COLUMNS', () => {
  it('lists exactly the columns later builds added', () => {
    // Literals on purpose: this is the set of columns an older database is
    // missing, so an entry dropped from the list strands that column forever.
    expect(ADDITIVE_COLUMNS.map(([table, clause]) => `${table}.${addedColumn(clause)}`)).toEqual([
      'sessions.last_model',
      'sessions.file_mtime',
      'sessions.usage_index_version',
      'sessions.durable_conversation_id',
      'sessions.root_conversation_id',
      'sessions.owner_task_id',
      'sessions.archived_at',
      'sessions.deleted_at',
      'sessions.imported_from_jsonl',
      'sessions.is_branch_head',
      'session_entries.input_tokens',
      'session_entries.output_tokens',
      'session_entries.cache_read_tokens',
      'session_entries.cache_write_tokens',
      'session_entries.total_tokens',
      'session_entries.duration_ms',
      'session_entries.cost',
      'session_entries.model',
      'session_entries.provider',
      'workspaces.trusted_at',
      'workspaces.trusted_manifest_json',
      'workspaces.remote_target_id',
      'workspaces.remote_cwd',
    ])
  })

  it('names only columns the create-table statements also declare', async () => {
    const { columnNames } = schemaProbe(db)
    for (const [table, clause] of ADDITIVE_COLUMNS) {
      expect(await columnNames(table)).toContain(addedColumn(clause))
    }
  })
})
