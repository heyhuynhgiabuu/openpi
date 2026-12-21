import fs from 'node:fs'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { deriveKeyId } from '../../../daemon/credentialCipher'
import { migrateLegacySafeStorageCredentials } from '../../../daemon/credentialMigration'
import type { RotationSummary } from '../../../daemon/credentialRotation'
import { readMasterKeyFile } from '../../../daemon/keyFile'
import { acquireDesktopLock, releaseDesktopLock } from '../desktopLock'
import type { CredentialCipher } from './credentialStore'

export interface LegacyMigrationRunnerOptions {
  readonly userDataDir: string
  readonly keyFilePath: string
  readonly appVersion: string
  readonly legacyCipher: CredentialCipher
  readonly platform?: NodeJS.Platform
}

/**
 * Fail-closed one-time migration runner from Electron `safeStorage` to `OPENPI_KEY_FILE`.
 * Deliberately opens `openpi.sqlite` via `openNodeSqliteDatabase` (NOT `openUnifiedDatabase`)
 * so missing databases are never created and existing rows are never purged or altered before
 * validating the keyfile, OS keychain availability, DB integrity, and exclusive `daemon.lock`.
 */
export async function runLegacyCredentialMigration(
  options: LegacyMigrationRunnerOptions
): Promise<RotationSummary> {
  const key = readMasterKeyFile(options.keyFilePath, { platform: options.platform })
  if (!(await options.legacyCipher.isAvailable())) {
    throw new Error('OS credential encryption (safeStorage) is unavailable; aborting migration')
  }
  const dbPath = path.join(options.userDataDir, 'openpi.sqlite')
  if (!fs.existsSync(dbPath)) {
    throw new Error(`OpenPi database not found at ${dbPath}`)
  }

  const lock = acquireDesktopLock(options.userDataDir, options.appVersion)
  let db: Awaited<ReturnType<typeof openNodeSqliteDatabase>> | null = null
  try {
    db = await openNodeSqliteDatabase(dbPath)
    await db.exec('PRAGMA foreign_keys = ON')
    const check = await db.get<{ quick_check?: string }>('PRAGMA quick_check(1)')
    if (check?.quick_check !== 'ok') {
      throw new Error('OpenPi database integrity check failed; aborting migration')
    }
    return await migrateLegacySafeStorageCredentials(db, {
      legacyCipher: options.legacyCipher,
      targetActive: { keyId: deriveKeyId(key), key },
    })
  } finally {
    if (db) await db.close().catch(() => undefined)
    releaseDesktopLock(lock)
  }
}
