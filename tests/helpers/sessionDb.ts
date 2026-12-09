import type { SqliteDatabase, SqliteValue } from '@earendil-works/chord/sqlite'

/**
 * Schema inspection helpers for the migration tests. `SqliteDatabase` returns
 * untyped rows, so each query is paired with the row shape its call site
 * expects.
 */

export interface ColumnInfo {
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
}

export function schemaProbe(db: SqliteDatabase) {
  function rows<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    // SAFETY: every call site passes a query whose columns match `T`.
    return db.all<T>(sql, ...params)
  }

  function first<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    // SAFETY: every call site passes a query whose columns match `T`.
    return db.get<T>(sql, ...params)
  }

  function columnInfo(table: string): Promise<ColumnInfo[]> {
    return rows<ColumnInfo>(`pragma table_info(${table})`)
  }

  async function columnNames(table: string): Promise<string[]> {
    return (await columnInfo(table)).map((column) => column.name)
  }

  async function defaultOf(table: string, column: string): Promise<string | null | undefined> {
    const row = await first<{ dflt_value: string | null }>(
      'select dflt_value from pragma_table_info(?) where name = ?',
      table,
      column
    )
    return row?.dflt_value
  }

  async function primaryKey(table: string): Promise<string[]> {
    return (await columnInfo(table))
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name)
  }

  async function indexColumns(index: string): Promise<string[]> {
    return (await rows<{ name: string }>(`pragma index_info(${index})`)).map((row) => row.name)
  }

  function indexList(table: string): Promise<Array<{ name: string; unique: number }>> {
    return rows<{ name: string; unique: number }>(`pragma index_list(${table})`)
  }

  async function notNullColumns(table: string): Promise<string[]> {
    return (await columnInfo(table))
      .filter((column) => column.notnull === 1)
      .map((column) => column.name)
  }

  /** A session needs its workspace first: the schema declares that foreign key. */
  async function insertWorkspace(): Promise<void> {
    await db.run(
      'insert or ignore into workspaces (path, display_name, last_opened_at) values (?, ?, ?)',
      '/work',
      'work',
      null
    )
  }

  async function insertSession(): Promise<void> {
    await insertWorkspace()
    await db.run(
      `insert into sessions (path, session_id, cwd, workspace_path, title, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
      '/sessions/a.jsonl',
      'sid-1',
      '/work',
      '/work',
      'a',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z'
    )
  }

  async function insertEntry(entryId: string): Promise<void> {
    await db.run(
      'insert into session_entries (session_path, entry_id, type, timestamp) values (?, ?, ?, ?)',
      '/sessions/a.jsonl',
      entryId,
      'message',
      '2026-01-01T00:00:00.000Z'
    )
  }

  return {
    rows,
    first,
    columnInfo,
    columnNames,
    defaultOf,
    primaryKey,
    indexColumns,
    indexList,
    notNullColumns,
    insertWorkspace,
    insertSession,
    insertEntry,
  }
}

/** The column name an additive clause adds, e.g. "add column cost real …" → cost. */
export function addedColumn(clause: string): string {
  const match = /^add column (\w+)\b/i.exec(clause.trim())
  if (!match?.[1]) throw new Error(`Unparsable additive clause: ${clause}`)
  return match[1]
}
