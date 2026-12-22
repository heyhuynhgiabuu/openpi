import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { Storage } from '@earendil-works/pi-durable'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'

/**
 * Open durable storage on an existing shared `SqliteDatabase` adapter (unified `openpi.sqlite`)
 * with an isolated table prefix (`pi_` by default). Callers must pass a non-closing adapter view
 * if host tables share the same underlying SQLite connection.
 */
export async function openSharedSqliteStorage(
  db: SqliteDatabase,
  prefix = 'pi_'
): Promise<Storage> {
  return SqliteStorage.open(db, { prefix })
}
