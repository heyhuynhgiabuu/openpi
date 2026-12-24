import {
  validateSqliteSchemaPrefix,
  type SqliteDatabase,
  type SqliteExecutor,
} from '@earendil-works/chord/sqlite'
import { z } from 'zod'

/**
 * Startup-only purge of soft-deleted durable conversations from unified `openpi.sqlite`
 * (Invariant #1 in `docs/decisions/2026-12-08-durable-native-architecture.md`).
 *
 * `pi-durable@1.9.0` has no `deleteConversation()` API and caches `#tails`/`#documents` in memory.
 * `DELETE_SESSIONS` therefore aborts live tasks and marks `sessions.deleted_at`; this function
 * runs strictly at startup BEFORE `SqliteStorage.open` / `Harness.open()` to physically remove
 * orphaned `pi_*` rows (including transitive child subagent conversations) and clear the purged
 * `sessions` rows.
 */

const idRowSchema = z.object({ id: z.number().int() })
const convIdRowSchema = z.object({ durable_conversation_id: z.number().int() })
const tableRowSchema = z.object({ name: z.string() })

const CHUNK_SIZE = 400

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function chunksOf(ids: readonly number[]): number[][] {
  const result: number[][] = []
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    result.push(ids.slice(i, i + CHUNK_SIZE))
  }
  return result
}

async function runChunked(
  tx: SqliteExecutor,
  sqlForPlaceholders: (ph: string) => string,
  ids: readonly number[]
): Promise<void> {
  for (const chunk of chunksOf(ids)) {
    await tx.run(sqlForPlaceholders(placeholders(chunk.length)), ...chunk)
  }
}

async function hasTable(db: SqliteExecutor, name: string): Promise<boolean> {
  const row = await db.get<Record<string, unknown>>(
    "select name from sqlite_master where type = 'table' and name = ?",
    name
  )
  return row !== undefined && tableRowSchema.safeParse(row).success
}

async function hasPiTables(db: SqliteExecutor, prefix: string): Promise<boolean> {
  return hasTable(db, `${prefix}conversations`)
}

async function collectTransitiveConversationIds(
  tx: SqliteExecutor,
  prefix: string,
  rootIds: readonly number[]
): Promise<number[]> {
  const collected = new Set<number>(rootIds)
  let frontier = [...rootIds]
  while (frontier.length > 0) {
    const next: number[] = []
    for (const chunk of chunksOf(frontier)) {
      const ph = placeholders(chunk.length)
      const directChildren = await tx.all<Record<string, unknown>>(
        `select id from ${prefix}conversations where owner_conversation_id in (${ph})`,
        ...chunk
      )
      const taskChildren = await tx.all<Record<string, unknown>>(
        `select c.id from ${prefix}conversations c
         join ${prefix}tasks t on t.id = c.owner_task_id
         where t.conversation_id in (${ph})`,
        ...chunk
      )
      for (const row of [...directChildren, ...taskChildren]) {
        const parsed = idRowSchema.safeParse(row)
        if (parsed.success && !collected.has(parsed.data.id)) {
          collected.add(parsed.data.id)
          next.push(parsed.data.id)
        }
      }
    }
    frontier = next
  }
  return [...collected]
}

async function collectIds(
  tx: SqliteExecutor,
  sqlForPlaceholders: (ph: string) => string,
  params: readonly number[]
): Promise<number[]> {
  const ids: number[] = []
  for (const chunk of chunksOf(params)) {
    const rows = await tx.all<Record<string, unknown>>(
      sqlForPlaceholders(placeholders(chunk.length)),
      ...chunk
    )
    for (const row of rows) {
      const parsed = idRowSchema.safeParse(row)
      if (parsed.success) ids.push(parsed.data.id)
    }
  }
  return ids
}

/**
 * Purge all soft-deleted durable conversations (`sessions.deleted_at IS NOT NULL`) and their
 * owned subagent trees from `${prefix}*` tables. Must run BEFORE `SqliteStorage.open()`.
 * Returns the number of durable conversations purged.
 */
export async function purgeDeletedDurableConversations(
  db: SqliteDatabase,
  prefix = 'pi_'
): Promise<number> {
  validateSqliteSchemaPrefix(prefix)

  const piExists = await hasPiTables(db, prefix)
  const deletedRows = await db.all<Record<string, unknown>>(
    'select durable_conversation_id from sessions where deleted_at is not null and durable_conversation_id is not null'
  )
  const rootIds: number[] = []
  for (const row of deletedRows) {
    const parsed = convIdRowSchema.safeParse(row)
    if (parsed.success) rootIds.push(parsed.data.durable_conversation_id)
  }

  if (rootIds.length === 0) {
    await db.run('delete from sessions where deleted_at is not null')
    return 0
  }

  if (!piExists) {
    return db.transaction(async (tx) => {
      if (await hasTable(tx, 'session_search_fts')) {
        await runChunked(
          tx,
          (ph) => `delete from session_search_fts where conversation_id in (${ph})`,
          rootIds
        )
      }
      if (await hasTable(tx, 'conversation_artifacts')) {
        await runChunked(
          tx,
          (ph) => `delete from conversation_artifacts where conversation_id in (${ph})`,
          rootIds
        )
      }
      await tx.run('delete from sessions where deleted_at is not null')
      return 0
    })
  }

  return db.transaction(async (tx) => {
    const convIds = await collectTransitiveConversationIds(tx, prefix, rootIds)

    const taskIds = await collectIds(
      tx,
      (ph) => `select id from ${prefix}tasks where conversation_id in (${ph})`,
      convIds
    )
    const entryIds = await collectIds(
      tx,
      (ph) => `select id from ${prefix}entries where conversation_id in (${ph})`,
      convIds
    )
    const submissionIds = await collectIds(
      tx,
      (ph) => `select id from ${prefix}submissions where conversation_id in (${ph})`,
      convIds
    )
    const convDocIds = await collectIds(
      tx,
      (ph) =>
        `select id from ${prefix}documents where scope_kind = 'conversation' and owner_id in (${ph})`,
      convIds
    )
    const taskDocIds = await collectIds(
      tx,
      (ph) => `select id from ${prefix}documents where scope_kind = 'task' and owner_id in (${ph})`,
      taskIds
    )
    const docIds = [...new Set([...convDocIds, ...taskDocIds])]

    await runChunked(
      tx,
      (ph) => `delete from ${prefix}document_revisions where document_id in (${ph})`,
      docIds
    )
    await runChunked(tx, (ph) => `delete from ${prefix}documents where id in (${ph})`, docIds)
    await runChunked(
      tx,
      (ph) => `delete from ${prefix}submissions where conversation_id in (${ph})`,
      convIds
    )
    await runChunked(
      tx,
      (ph) => `delete from ${prefix}tasks where conversation_id in (${ph})`,
      convIds
    )
    await runChunked(
      tx,
      (ph) => `delete from ${prefix}entries where conversation_id in (${ph})`,
      convIds
    )
    if (await hasTable(tx, 'session_search_fts')) {
      await runChunked(
        tx,
        (ph) => `delete from session_search_fts where conversation_id in (${ph})`,
        convIds
      )
    }
    if (await hasTable(tx, 'conversation_artifacts')) {
      await runChunked(
        tx,
        (ph) => `delete from conversation_artifacts where conversation_id in (${ph})`,
        convIds
      )
    }
    await runChunked(tx, (ph) => `delete from ${prefix}conversations where id in (${ph})`, convIds)

    const allRecordIds = [
      ...new Set([...convIds, ...taskIds, ...entryIds, ...submissionIds, ...docIds]),
    ]
    await runChunked(
      tx,
      (ph) => `delete from ${prefix}record_ids where id in (${ph})`,
      allRecordIds
    )

    await runChunked(
      tx,
      (ph) => `delete from sessions where durable_conversation_id in (${ph})`,
      convIds
    )
    await runChunked(
      tx,
      (ph) => `delete from sessions where root_conversation_id in (${ph})`,
      convIds
    )
    await tx.run('delete from sessions where deleted_at is not null')
    return convIds.length
  })
}
