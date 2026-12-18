import fs from 'node:fs'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { openSharedSqliteStorage } from '../pi/durable/storage'
import { runMigrations } from '../session/sessionMigration'
import { purgeDeletedDurableConversations } from './durablePurge'
import {
  isSqliteCorruptionError,
  quarantineSqliteFiles,
  SqliteIntegrityCheckError,
} from './sqliteErrors'

/**
 * Single owner of unified `openpi.sqlite` in Electron Main (Stage 3.1).
 *
 * Enforces:
 * - Startup integrity check (`PRAGMA quick_check(1)`) strictly BEFORE migrations or purges,
 *   with opt-in atomic quarantine (`recoverOnCorrupt`) of DB + WAL/SHM/journal sidecars.
 * - Invariant #1: runs `purgeDeletedDurableConversations()` strictly BEFORE `SqliteStorage.open()`.
 * - Invariant #3: exposes ONE `@earendil-works/chord/sqlite/node` `NodeSqliteDatabase` serial queue
 *   shared by both OpenPi host tables and durable storage (`{ prefix: 'pi_' }`).
 */

export type UnifiedDurableStorage = Awaited<ReturnType<typeof openSharedSqliteStorage>>

export interface UnifiedDatabase {
  readonly db: SqliteDatabase
  readonly storage: UnifiedDurableStorage
  readonly purgedConversations: number
  readonly recoveredFromCorruptPath: string | null
  close(): Promise<void>
}

export interface OpenUnifiedDatabaseOptions {
  /** Table prefix for pi-durable tables (default: `'pi_'`). */
  prefix?: string
  /** Quarantine corrupt DB + sidecars and retry once with a fresh DB (default: `false`). */
  recoverOnCorrupt?: boolean
  /** Optional warning callback invoked if corruption recovery occurs. */
  onWarn?: (message: string) => void
}

/**
 * Delegating `SqliteDatabase` view whose `close()` is a no-op so `SqliteStorage.close()` cannot
 * close the shared `openpi.sqlite` handle underneath OpenPi host stores.
 */
export function createNonClosingSqliteView(db: SqliteDatabase): SqliteDatabase {
  return {
    exec: (sql: string) => db.exec(sql),
    run: (sql: string, ...params: SqliteValue[]) => db.run(sql, ...params),
    runCounted: (sql: string, ...params: SqliteValue[]) => db.runCounted(sql, ...params),
    get: <T extends object>(sql: string, ...params: SqliteValue[]) => db.get<T>(sql, ...params),
    all: <T extends object>(sql: string, ...params: SqliteValue[]) => db.all<T>(sql, ...params),
    transaction: <T>(callback: (tx: SqliteExecutor) => Promise<T>) => db.transaction(callback),
    close: async () => undefined,
  }
}

async function runQuickCheck(db: SqliteDatabase): Promise<void> {
  const rows = await db.all<{ quick_check?: string }>('PRAGMA quick_check(1)')
  const first = rows[0]?.quick_check
  if (rows.length !== 1 || first !== 'ok') {
    throw new SqliteIntegrityCheckError(`PRAGMA quick_check(1) failed: ${String(first ?? 'empty')}`)
  }
}

async function openOnce(
  dbPath: string,
  prefix: string,
  recoveredFromCorruptPath: string | null
): Promise<UnifiedDatabase> {
  const db = await openNodeSqliteDatabase(dbPath)
  try {
    // `openNodeSqliteDatabase` sets WAL/synchronous/autocheckpoint but does not enable foreign keys.
    await db.exec('PRAGMA foreign_keys = ON')
    await runQuickCheck(db)
    await runMigrations(db)
    const purgedConversations = await purgeDeletedDurableConversations(db, prefix)
    const storage = await openSharedSqliteStorage(createNonClosingSqliteView(db), prefix)

    let closed = false
    return {
      db,
      storage,
      purgedConversations,
      recoveredFromCorruptPath,
      async close(): Promise<void> {
        if (closed) return
        closed = true
        try {
          await storage.close(BACKGROUND_CONTEXT)
        } finally {
          await db.close()
        }
      },
    }
  } catch (error) {
    await db.close().catch(() => undefined)
    throw error
  }
}

function hasDatabaseFilesOnDisk(dbPath: string): boolean {
  return dbPath !== ':memory:' && (fs.existsSync(dbPath) || fs.existsSync(`${dbPath}-wal`))
}

export async function openUnifiedDatabase(
  dbPath: string,
  options: OpenUnifiedDatabaseOptions = {}
): Promise<UnifiedDatabase> {
  const prefix = options.prefix ?? 'pi_'
  try {
    return await openOnce(dbPath, prefix, null)
  } catch (error) {
    if (
      options.recoverOnCorrupt === true &&
      hasDatabaseFilesOnDisk(dbPath) &&
      isSqliteCorruptionError(error)
    ) {
      const quarantined = quarantineSqliteFiles(dbPath)
      options.onWarn?.(
        `[sqlite] Detected corrupted database; quarantined backup to ${quarantined ?? dbPath} and initialized a fresh database.`
      )
      return openOnce(dbPath, prefix, quarantined)
    }
    throw error
  }
}
