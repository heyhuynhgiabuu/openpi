import type {
  AnyModel,
  ModelsStore,
  ModelsStoreEntry,
  ModelsStoreOperationOptions,
} from '@earendil-works/pi-ai'
import { z } from 'zod'
import type { SyncSqliteLike } from './sqliteLike'

/**
 * SQLite-backed `ModelsStore` for `@earendil-works/pi-ai` dynamic provider catalogs.
 */

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS provider_model_catalogs (
    provider_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )
`

const payloadRowSchema = z.object({
  payload: z.string(),
})

const storedEntrySchema = z.object({
  models: z.array(z.record(z.string(), z.unknown())),
  lastModified: z.number().optional(),
  checkedAt: z.number().optional(),
  etag: z.string().optional(),
})

export class SqliteModelsStore implements ModelsStore {
  private readonly db: SyncSqliteLike

  constructor(db: SyncSqliteLike) {
    this.db = db
    this.db.exec(CREATE_TABLE_SQL)
  }

  async read(
    providerId: string,
    options?: ModelsStoreOperationOptions
  ): Promise<ModelsStoreEntry | undefined> {
    options?.signal?.throwIfAborted()
    const raw = this.db
      .prepare('SELECT payload FROM provider_model_catalogs WHERE provider_id = ?')
      .get(providerId)
    if (raw === undefined) return undefined
    const row = payloadRowSchema.safeParse(raw)
    if (!row.success) return undefined
    try {
      const parsed = storedEntrySchema.safeParse(JSON.parse(row.data.payload))
      if (!parsed.success) return undefined
      const entry: ModelsStoreEntry = {
        // SAFETY: `ModelsStoreEntry.models` was serialized verbatim by `write()` from `pi-ai` `AnyModel[]`.
        models: parsed.data.models as unknown as readonly AnyModel[],
      }
      if (parsed.data.lastModified !== undefined) entry.lastModified = parsed.data.lastModified
      if (parsed.data.checkedAt !== undefined) entry.checkedAt = parsed.data.checkedAt
      if (parsed.data.etag !== undefined) entry.etag = parsed.data.etag
      return entry
    } catch {
      return undefined
    }
  }

  async write(
    providerId: string,
    entry: ModelsStoreEntry,
    options?: ModelsStoreOperationOptions
  ): Promise<void> {
    options?.signal?.throwIfAborted()
    this.db
      .prepare(
        `INSERT INTO provider_model_catalogs (provider_id, payload, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           payload = excluded.payload,
           updated_at = excluded.updated_at`
      )
      .run(providerId, JSON.stringify(entry), Date.now())
  }

  async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
    options?.signal?.throwIfAborted()
    this.db.prepare('DELETE FROM provider_model_catalogs WHERE provider_id = ?').run(providerId)
  }
}
