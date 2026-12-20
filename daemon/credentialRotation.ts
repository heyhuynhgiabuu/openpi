import { isUint8Array } from 'node:util/types'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { VersionedCredentialCipher } from './credentialCipher'

export interface CredentialTableSpec {
  readonly table: 'provider_credentials' | 'mcp_oauth_state' | 'web_search_credentials'
  readonly pk: 'provider_id' | 'server_key' | 'provider'
}

export const CREDENTIAL_TABLES: readonly CredentialTableSpec[] = Object.freeze([
  { table: 'provider_credentials', pk: 'provider_id' },
  { table: 'mcp_oauth_state', pk: 'server_key' },
  { table: 'web_search_credentials', pk: 'provider' },
])

export interface RotationSummary {
  readonly activeKeyId: string
  readonly rotated: number
  readonly skipped: number
  readonly byTable: Record<CredentialTableSpec['table'], { rotated: number; skipped: number }>
}

const binaryPayloadSchema = z.custom<Uint8Array | Buffer>(
  (value): value is Uint8Array | Buffer => Buffer.isBuffer(value) || isUint8Array(value)
)

const credentialRowSchema = z.object({
  id: z.string(),
  payload: binaryPayloadSchema,
})

function toBuffer(payload: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
}

/**
 * Atomically re-encrypts all credential rows across the three encrypted stores to `cipher.activeKeyId`.
 *
 * Concurrency contract: run strictly at startup or offline under exclusive database ownership,
 * never concurrently with in-flight store `chains` / `writeChain` operations.
 */
export async function rotateCredentialRows(
  db: SqliteDatabase,
  cipher: VersionedCredentialCipher
): Promise<RotationSummary> {
  if (!(await cipher.isAvailable()) || !cipher.activeKeyId) {
    throw new Error('Cannot rotate credentials: target credential cipher is unavailable')
  }
  const activeKeyId = cipher.activeKeyId
  const byTable: RotationSummary['byTable'] = {
    provider_credentials: { rotated: 0, skipped: 0 },
    mcp_oauth_state: { rotated: 0, skipped: 0 },
    web_search_credentials: { rotated: 0, skipped: 0 },
  }
  let rotated = 0
  let skipped = 0

  await db.transaction(async (tx) => {
    for (const spec of CREDENTIAL_TABLES) {
      const exists = await tx.get(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
        spec.table
      )
      if (exists === undefined) continue
      const rawRows = await tx.all(`SELECT ${spec.pk} AS id, payload FROM ${spec.table}`)
      for (const raw of rawRows) {
        const parsed = credentialRowSchema.safeParse(raw)
        if (!parsed.success) {
          throw new Error(`Invalid credential row in ${spec.table}`)
        }
        const blob = toBuffer(parsed.data.payload)
        const inspection = cipher.inspectEnvelope(blob)
        if (inspection.format === 'aes-256-gcm' && inspection.keyId === activeKeyId) {
          skipped += 1
          byTable[spec.table].skipped += 1
          continue
        }
        const plaintext = await cipher.decrypt(blob)
        const encrypted = await cipher.encrypt(plaintext)
        const view = new Uint8Array(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength)
        await tx.run(
          `UPDATE ${spec.table} SET payload = ?, updated_at = ? WHERE ${spec.pk} = ?`,
          view,
          Date.now(),
          parsed.data.id
        )
        rotated += 1
        byTable[spec.table].rotated += 1
      }
    }
  })

  return { activeKeyId, rotated, skipped, byTable }
}
