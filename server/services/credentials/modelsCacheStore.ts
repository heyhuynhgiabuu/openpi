import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type {
  AnyModel,
  ModelsStore,
  ModelsStoreEntry,
  ModelsStoreOperationOptions,
} from '@earendil-works/pi-ai'
import { z } from 'zod'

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

const modelCostSchema = z
  .object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
  })
  .passthrough()

const baseModelFields = {
  id: z.string(),
  name: z.string(),
  api: z.string(),
  provider: z.string(),
  baseUrl: z.string(),
  input: z.array(z.enum(['text', 'image'])),
  cost: modelCostSchema,
}

const chatModelSchema = z
  .object({
    ...baseModelFields,
    type: z.literal('chat').optional(),
    reasoning: z.boolean(),
    contextWindow: z.number(),
    maxTokens: z.number(),
  })
  .passthrough()

const imageModelSchema = z
  .object({
    ...baseModelFields,
    type: z.literal('image'),
    output: z.array(z.enum(['text', 'image'])),
  })
  .passthrough()

const classifierModelSchema = z
  .object({
    ...baseModelFields,
    type: z.literal('classifier'),
    contextWindow: z.number(),
  })
  .passthrough()

const anyModelSchema: z.ZodType<AnyModel> = z.union([
  imageModelSchema,
  classifierModelSchema,
  chatModelSchema,
]) as z.ZodType<AnyModel>

const storedEntrySchema = z.object({
  models: z.array(anyModelSchema),
  lastModified: z.number().optional(),
  checkedAt: z.number().optional(),
  etag: z.string().optional(),
})

export class SqliteModelsStore implements ModelsStore {
  private readonly db: SqliteDatabase

  private constructor(db: SqliteDatabase) {
    this.db = db
  }

  static async open(db: SqliteDatabase): Promise<SqliteModelsStore> {
    await db.exec(CREATE_TABLE_SQL)
    return new SqliteModelsStore(db)
  }

  async read(
    providerId: string,
    options?: ModelsStoreOperationOptions
  ): Promise<ModelsStoreEntry | undefined> {
    options?.signal?.throwIfAborted()
    const raw = await this.db.get<Record<string, unknown>>(
      'SELECT payload FROM provider_model_catalogs WHERE provider_id = ?',
      providerId
    )
    if (raw === undefined) return undefined
    const row = payloadRowSchema.safeParse(raw)
    if (!row.success) return undefined
    try {
      const parsed = storedEntrySchema.safeParse(JSON.parse(row.data.payload))
      if (!parsed.success) return undefined
      const entry: ModelsStoreEntry = { models: parsed.data.models }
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
    await this.db.run(
      `INSERT INTO provider_model_catalogs (provider_id, payload, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET
         payload = excluded.payload,
         updated_at = excluded.updated_at`,
      providerId,
      JSON.stringify(entry),
      Date.now()
    )
  }

  async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
    options?.signal?.throwIfAborted()
    await this.db.run('DELETE FROM provider_model_catalogs WHERE provider_id = ?', providerId)
  }
}
