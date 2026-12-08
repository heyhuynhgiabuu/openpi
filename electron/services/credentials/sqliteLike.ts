/**
 * Minimal synchronous SQLite contract shared by `better-sqlite3` (Stage 2 Electron Main)
 * and `node:sqlite` `DatabaseSync` (tests and Stage 3 unified `openpi.sqlite`).
 */

export type SqliteBindValue = string | number | bigint | Uint8Array | Buffer | null

export interface SyncSqliteStatement {
  run(...params: SqliteBindValue[]): unknown
  get(...params: SqliteBindValue[]): unknown
  all(...params: SqliteBindValue[]): unknown[]
}

export interface SyncSqliteLike {
  exec(sql: string): unknown
  prepare(sql: string): SyncSqliteStatement
}
