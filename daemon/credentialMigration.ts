import { isUint8Array } from 'node:util/types'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import {
  createAesGcmCredentialCipher,
  isAesGcmEnvelope,
  type KeyringEntry,
} from './credentialCipher'
import {
  CREDENTIAL_TABLES,
  rotateCredentialRows,
  type CredentialTableSpec,
  type RotationSummary,
} from './credentialRotation'

export interface LegacyCredentialCounts {
  readonly total: number
  readonly byTable: Record<CredentialTableSpec['table'], number>
}

export interface SafeStorageMigrationOptions {
  readonly legacyCipher: CredentialCipher
  readonly targetActive: KeyringEntry
  readonly previousKeys?: readonly KeyringEntry[]
}

const binaryPayloadSchema = z.custom<Uint8Array | Buffer>(
  (value): value is Uint8Array | Buffer => Buffer.isBuffer(value) || isUint8Array(value)
)

const payloadRowSchema = z.object({
  payload: binaryPayloadSchema,
})

function toBuffer(payload: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
}

/**
 * Counts credential rows across encrypted tables whose raw BLOB payload does not
 * carry the `aes-256-gcm:` envelope prefix, without attempting decryption.
 * Missing lazily created tables are skipped cleanly.
 */
export async function countLegacyCredentialRows(
  db: SqliteDatabase
): Promise<LegacyCredentialCounts> {
  const byTable: LegacyCredentialCounts['byTable'] = {
    provider_credentials: 0,
    mcp_oauth_state: 0,
    web_search_credentials: 0,
  }
  let total = 0

  for (const spec of CREDENTIAL_TABLES) {
    const exists = await db.get(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      spec.table
    )
    if (exists === undefined) continue
    const rawRows = await db.all(`SELECT payload FROM ${spec.table}`)
    for (const raw of rawRows) {
      const parsed = payloadRowSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error(`Invalid credential row in ${spec.table}`)
      }
      if (!isAesGcmEnvelope(toBuffer(parsed.data.payload))) {
        total += 1
        byTable[spec.table] += 1
      }
    }
  }

  return { total, byTable }
}

/**
 * Atomically migrates legacy `safeStorage` credential rows into versioned
 * AES-256-GCM envelopes using `rotateCredentialRows` under exclusive DB ownership.
 */
export async function migrateLegacySafeStorageCredentials(
  db: SqliteDatabase,
  options: SafeStorageMigrationOptions
): Promise<RotationSummary> {
  if (!(await options.legacyCipher.isAvailable())) {
    throw new Error(
      'Cannot migrate legacy credentials: OS keychain / legacy safeStorage cipher is unavailable'
    )
  }
  const hybridCipher = createAesGcmCredentialCipher({
    active: options.targetActive,
    previous: options.previousKeys,
    legacyFallback: options.legacyCipher,
  })
  return rotateCredentialRows(db, hybridCipher)
}
