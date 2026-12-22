import { isUint8Array } from 'node:util/types'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
} from '@earendil-works/pi-ai'
import { z } from 'zod'

/**
 * Electron `safeStorage`-backed `CredentialStore` for `@earendil-works/pi-ai`.
 *
 * Security invariants:
 * - Fail-closed: refuses to encrypt or decrypt when OS keychain encryption is unavailable.
 * - `list()` reads only non-secret metadata (`provider_id`, `credential_type`) and never decrypts.
 * - `modify()` and `delete()` are strictly serialized per `providerId` so concurrent OAuth token
 *   refreshes cannot race and invalidate a rotated refresh token.
 * - Error messages never include raw secret values.
 */

export interface CredentialCipher {
  isAvailable(): Promise<boolean>
  encrypt(plaintext: string): Promise<Buffer>
  decrypt(ciphertext: Buffer): Promise<string>
}

export interface ElectronSafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  isAsyncEncryptionAvailable?(): Promise<boolean>
  encryptStringAsync?(plainText: string): Promise<Buffer>
  decryptStringAsync?(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export function createElectronSafeStorageCipher(
  safeStorage: ElectronSafeStorageLike
): CredentialCipher {
  const isAvailable = async (): Promise<boolean> =>
    typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable()

  return {
    isAvailable,
    encrypt: async (plaintext: string): Promise<Buffer> => {
      if (!(await isAvailable())) {
        throw new Error('OS credential encryption (safeStorage) is unavailable; refusing plaintext')
      }
      return typeof safeStorage.encryptStringAsync === 'function'
        ? safeStorage.encryptStringAsync(plaintext)
        : safeStorage.encryptString(plaintext)
    },
    decrypt: async (ciphertext: Buffer): Promise<string> => {
      if (!(await isAvailable())) {
        throw new Error('OS credential encryption (safeStorage) is unavailable')
      }
      if (typeof safeStorage.decryptStringAsync === 'function') {
        const decrypted = await safeStorage.decryptStringAsync(ciphertext)
        return decrypted.result
      }
      return safeStorage.decryptString(ciphertext)
    },
  }
}

const apiKeyCredentialSchema = z.object({
  type: z.literal('api_key'),
  key: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
})

const oauthCredentialSchema = z
  .object({
    type: z.literal('oauth'),
    refresh: z.string(),
    access: z.string(),
    expires: z.number(),
  })
  .passthrough()

export const credentialSchema: z.ZodType<Credential> = z.union([
  apiKeyCredentialSchema,
  oauthCredentialSchema,
])

const binaryPayloadSchema = z.custom<Uint8Array | Buffer>(
  (value): value is Uint8Array | Buffer => Buffer.isBuffer(value) || isUint8Array(value)
)

const credentialRowSchema = z.object({
  payload: binaryPayloadSchema,
})

const credentialListRowSchema = z.object({
  providerId: z.string(),
  type: z.enum(['api_key', 'oauth']),
})

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS provider_credentials (
    provider_id TEXT PRIMARY KEY,
    credential_type TEXT NOT NULL,
    payload BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  )
`

function waitForPrevious(previous: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal)
    return previous.then(
      () => undefined,
      () => undefined
    )
  if (signal.aborted)
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    previous.then(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
    )
  })
}

export class SafeStorageCredentialStore implements CredentialStore {
  private readonly db: SqliteDatabase
  private readonly cipher: CredentialCipher
  private readonly chains = new Map<string, Promise<unknown>>()

  private constructor(db: SqliteDatabase, cipher: CredentialCipher) {
    this.db = db
    this.cipher = cipher
  }

  static async open(
    db: SqliteDatabase,
    cipher: CredentialCipher
  ): Promise<SafeStorageCredentialStore> {
    await db.exec(CREATE_TABLE_SQL)
    return new SafeStorageCredentialStore(db, cipher)
  }

  private enqueue<T>(
    providerId: string,
    task: () => Promise<T>,
    options?: AuthOperationOptions
  ): Promise<T> {
    options?.signal?.throwIfAborted()
    const previous = this.chains.get(providerId) ?? Promise.resolve()
    const callerPromise = waitForPrevious(previous, options?.signal).then(() => {
      options?.signal?.throwIfAborted()
      return task()
    })
    // Keep the queue tail waiting on both `previous` and `callerPromise` so aborting a queued
    // waiter never lets a later caller jump ahead of still-running earlier work.
    const tail = Promise.allSettled([previous, callerPromise]).then(() => {
      if (this.chains.get(providerId) === tail) this.chains.delete(providerId)
    })
    this.chains.set(providerId, tail)
    return callerPromise
  }

  private async readFromDb(providerId: string): Promise<Credential | undefined> {
    const raw = await this.db.get<Record<string, unknown>>(
      'SELECT payload FROM provider_credentials WHERE provider_id = ?',
      providerId
    )
    if (raw === undefined) return undefined
    if (!(await this.cipher.isAvailable())) {
      throw new Error(
        `Cannot read credential for provider "${providerId}": OS encryption unavailable`
      )
    }
    const parsedRow = credentialRowSchema.safeParse(raw)
    if (!parsedRow.success) {
      throw new Error(`Stored credential payload for provider "${providerId}" is invalid`)
    }
    const blob = Buffer.isBuffer(parsedRow.data.payload)
      ? parsedRow.data.payload
      : Buffer.from(parsedRow.data.payload)
    let plaintext: string
    try {
      plaintext = await this.cipher.decrypt(blob)
    } catch {
      throw new Error(`Failed to decrypt credential for provider "${providerId}"`)
    }
    let decoded: unknown
    try {
      decoded = JSON.parse(plaintext)
    } catch {
      throw new Error(`Stored credential JSON for provider "${providerId}" is corrupted`)
    }
    const parsed = credentialSchema.safeParse(decoded)
    if (!parsed.success) {
      throw new Error(`Stored credential schema for provider "${providerId}" is invalid`)
    }
    return parsed.data
  }

  async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted()
    return this.readFromDb(providerId)
  }

  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted()
    const rows = await this.db.all<Record<string, unknown>>(
      'SELECT provider_id AS providerId, credential_type AS type FROM provider_credentials ORDER BY provider_id ASC'
    )
    const infos: CredentialInfo[] = []
    for (const row of rows) {
      const parsed = credentialListRowSchema.safeParse(row)
      if (parsed.success) infos.push(parsed.data)
    }
    return infos
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    return this.enqueue(
      providerId,
      async () => {
        options?.signal?.throwIfAborted()
        const current = await this.readFromDb(providerId)
        const next = await fn(current)
        options?.signal?.throwIfAborted()
        if (next === undefined) return current
        const validated = credentialSchema.safeParse(next)
        if (!validated.success) {
          throw new Error(`Refusing to persist invalid credential for provider "${providerId}"`)
        }
        if (!(await this.cipher.isAvailable())) {
          throw new Error(
            `Cannot store credential for provider "${providerId}": OS encryption unavailable`
          )
        }
        const encrypted = await this.cipher.encrypt(JSON.stringify(validated.data))
        await this.db.run(
          `INSERT INTO provider_credentials (provider_id, credential_type, payload, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(provider_id) DO UPDATE SET
             credential_type = excluded.credential_type,
             payload = excluded.payload,
             updated_at = excluded.updated_at`,
          providerId,
          validated.data.type,
          new Uint8Array(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength),
          Date.now()
        )
        return validated.data
      },
      options
    )
  }

  async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    return this.enqueue(
      providerId,
      async () => {
        options?.signal?.throwIfAborted()
        await this.db.run('DELETE FROM provider_credentials WHERE provider_id = ?', providerId)
      },
      options
    )
  }
}
