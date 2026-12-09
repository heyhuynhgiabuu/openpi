import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { Storage } from '@earendil-works/pi-durable'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { openNodeJsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import type { DurableBackend } from './types'

const SQLITE_FILENAME = 'durable.sqlite'

/** Detect an existing legacy JSONL durable store directory so reopening never loses history. */
function hasLegacyJsonlStore(directory: string): boolean {
  if (!existsSync(directory)) return false
  try {
    return readdirSync(directory).some((name) => name.endsWith('.jsonl'))
  } catch {
    return false
  }
}

/**
 * Open the durable store.
 *
 * `sqlite` uses pi-durable's `openNodeSqliteStorage` (`node:sqlite`, built into Node >= 22.13 and
 * Electron 41 with no native ABI mismatch between dev sidecar and Electron). When reopening an
 * existing directory that only contains legacy JSONL files (no `durable.sqlite`), it transparently
 * falls back to `openNodeJsonlStorage` so existing durable sessions remain readable without loss.
 */
export async function openDurableStorage(
  options: { backend: DurableBackend; directory?: string; requireStore?: boolean },
  context: Context
): Promise<Storage> {
  if (options.backend === 'memory') return new MemoryStorage()
  if (!options.directory) {
    throw new Error(`durable backend '${options.backend}' requires a directory`)
  }
  // Reopening an existing session: a missing directory is a lost store, not a new one to create,
  // because the export that follows would write an empty history over the session's file.
  if (options.requireStore && !existsSync(options.directory)) {
    throw new Error(`the store for this session is missing: ${options.directory}`)
  }
  if (options.backend === 'jsonl') {
    return openNodeJsonlStorage(options.directory, context)
  }
  const sqlitePath = join(options.directory, SQLITE_FILENAME)
  const hasSqlite = existsSync(sqlitePath)
  const hasLegacy = !hasSqlite && hasLegacyJsonlStore(options.directory)
  if (options.requireStore && !hasSqlite && !hasLegacy) {
    throw new Error(`the store for this session is missing: ${options.directory}`)
  }
  if (hasLegacy) {
    return openNodeJsonlStorage(options.directory, context)
  }
  return openNodeSqliteStorage(sqlitePath)
}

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
