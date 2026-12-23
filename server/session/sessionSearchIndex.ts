import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { SessionSearchHit } from '../../src/lib/ipc/sessionSearch'
import {
  buildSafeFtsQuery,
  extractIndexedText,
  SEARCH_MAX_ENTRY_BYTES,
  SEARCH_MAX_QUERY_LEN,
  SEARCH_MAX_TOKENS,
} from './sessionSearchText'

export { buildSafeFtsQuery, SEARCH_MAX_ENTRY_BYTES, SEARCH_MAX_QUERY_LEN, SEARCH_MAX_TOKENS }
export const SEARCH_BATCH_SIZE = 200
const WATERMARK_KEY = 'last_entry_id'

const entryRowSchema = z.object({
  id: z.number().int(),
  conversation_id: z.number().int(),
  record: z.string(),
})

const sessionMetaRowSchema = z.object({
  durable_conversation_id: z.number().int(),
  workspace_path: z.string(),
  title: z.string(),
  deleted_at: z.string().nullable(),
  owner_task_id: z.number().int().nullable(),
})

const watermarkRowSchema = z.object({ value: z.string() })
const piConvRowSchema = z.object({
  id: z.number().int(),
  owner_task_id: z.number().int().nullable(),
})

const ftsHitRowSchema = z.object({
  conversation_id: z.number().int(),
  entry_id: z.number().int(),
  workspace_path: z.string(),
  role: z.string(),
  title: z.string(),
  snippet: z.string(),
})

async function hasTable(db: SqliteDatabase, name: string): Promise<boolean> {
  const row = await db.get<{ name: string }>(
    "select name from sqlite_master where type = 'table' and name = ?",
    name
  )
  return Boolean(row?.name)
}

export interface SessionSearchIndex {
  sync(): Promise<number>
  search(input: {
    query: string
    conversationId?: number
    workspacePath?: string
    limit?: number
  }): Promise<SessionSearchHit[]>
  readEntries(input: {
    conversationId: number
    startEntryId?: number
    limit?: number
  }): Promise<Array<{ entryId: number; role: string; text: string }>>
}

export function createSessionSearchIndex(db: SqliteDatabase, prefix = 'pi_'): SessionSearchIndex {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(prefix)) {
    throw new Error(`Invalid SQLite schema prefix: ${prefix}`)
  }
  const entriesTable = `${prefix}entries`
  const conversationsTable = `${prefix}conversations`
  let syncChain: Promise<number> = Promise.resolve(0)

  const syncOnce = async (): Promise<number> => {
    if (!(await hasTable(db, entriesTable)) || !(await hasTable(db, 'session_search_fts'))) {
      return 0
    }
    let totalIndexed = 0
    for (;;) {
      const wmRow = await db.get<Record<string, unknown>>(
        'select value from session_search_state where key = ?',
        WATERMARK_KEY
      )
      const wmParsed = wmRow ? watermarkRowSchema.safeParse(wmRow) : null
      const lastId = wmParsed?.success ? Number.parseInt(wmParsed.data.value, 10) || 0 : 0

      const rows = await db.all<Record<string, unknown>>(
        `select id, conversation_id, record from ${entriesTable} where id > ? order by id asc limit ?`,
        lastId,
        SEARCH_BATCH_SIZE
      )
      if (rows.length === 0) break

      const parsedRows = rows
        .map((r) => entryRowSchema.safeParse(r))
        .filter((r) => r.success)
        .map((r) => r.data)
      if (parsedRows.length === 0) break

      const convIds = [...new Set(parsedRows.map((r) => r.conversation_id))]
      const ph = convIds.map(() => '?').join(', ')
      const metaByConv = new Map<number, z.infer<typeof sessionMetaRowSchema>>()
      if (await hasTable(db, 'sessions')) {
        const metaRows = await db.all<Record<string, unknown>>(
          `select durable_conversation_id, workspace_path, title, deleted_at, owner_task_id
           from sessions where durable_conversation_id in (${ph})`,
          ...convIds
        )
        for (const m of metaRows) {
          const parsed = sessionMetaRowSchema.safeParse(m)
          if (parsed.success) metaByConv.set(parsed.data.durable_conversation_id, parsed.data)
        }
      }
      const ownedConvIds = new Set<number>()
      if (await hasTable(db, conversationsTable)) {
        const piConvRows = await db.all<Record<string, unknown>>(
          `select id, owner_task_id from ${conversationsTable} where id in (${ph})`,
          ...convIds
        )
        for (const row of piConvRows) {
          const parsed = piConvRowSchema.safeParse(row)
          if (parsed.success && parsed.data.owner_task_id !== null) ownedConvIds.add(parsed.data.id)
        }
      }

      const maxSeenId = parsedRows[parsedRows.length - 1].id
      const batchIndexed = await db.transaction(async (tx) => {
        let count = 0
        for (const row of parsedRows) {
          if (ownedConvIds.has(row.conversation_id)) continue
          const meta = metaByConv.get(row.conversation_id)
          if (meta && (meta.deleted_at !== null || meta.owner_task_id !== null)) continue
          const extracted = extractIndexedText(row.record)
          if (!extracted) continue
          await tx.run(
            `insert into session_search_fts
               (conversation_id, entry_id, workspace_path, role, title, content)
             values (?, ?, ?, ?, ?, ?)`,
            row.conversation_id,
            row.id,
            meta?.workspace_path ?? '',
            extracted.role,
            meta?.title ?? '',
            extracted.content
          )
          count += 1
        }
        await tx.run(
          `insert into session_search_state(key, value) values (?, ?)
           on conflict(key) do update set value = excluded.value`,
          WATERMARK_KEY,
          String(maxSeenId)
        )
        return count
      })
      totalIndexed += batchIndexed
      if (parsedRows.length < SEARCH_BATCH_SIZE) break
    }
    return totalIndexed
  }

  const sync = (): Promise<number> => {
    const next = syncChain.then(syncOnce, syncOnce)
    syncChain = next.catch(() => 0)
    return next
  }

  return {
    sync,
    async search(input) {
      const ftsQuery = buildSafeFtsQuery(input.query)
      if (!ftsQuery) return []
      await sync()
      if (!(await hasTable(db, 'session_search_fts'))) return []
      const limit = Math.min(Math.max(input.limit ?? 15, 1), 50)
      const hasSessions = await hasTable(db, 'sessions')
      const clauses = ['session_search_fts match ?']
      const params: Array<string | number> = [ftsQuery]
      if (input.conversationId !== undefined) {
        clauses.push('session_search_fts.conversation_id = ?')
        params.push(input.conversationId)
      }
      if (hasSessions) {
        clauses.push('s.deleted_at is null', 's.owner_task_id is null', 's.archived_at is null')
        if (input.workspacePath !== undefined) {
          clauses.push('s.workspace_path = ?')
          params.push(input.workspacePath)
        }
      } else if (input.workspacePath !== undefined) {
        clauses.push('session_search_fts.workspace_path = ?')
        params.push(input.workspacePath)
      }
      if (await hasTable(db, conversationsTable)) {
        clauses.push(
          `not exists (
            select 1 from ${conversationsTable} c
            where c.id = session_search_fts.conversation_id
              and c.owner_task_id is not null
          )`
        )
      }
      params.push(limit)
      const innerSql = hasSessions
        ? `select session_search_fts.conversation_id, session_search_fts.entry_id,
                  s.workspace_path, session_search_fts.role, s.title,
                  snippet(session_search_fts, 5, '[', ']', '…', 20) as snippet,
                  bm25(session_search_fts) as score
           from session_search_fts
           join sessions s on s.durable_conversation_id = session_search_fts.conversation_id
           where ${clauses.join(' and ')}`
        : `select conversation_id, entry_id, workspace_path, role, title,
                  snippet(session_search_fts, 5, '[', ']', '…', 20) as snippet,
                  bm25(session_search_fts) as score
           from session_search_fts
           where ${clauses.join(' and ')}`
      const sql =
        input.conversationId !== undefined
          ? `${innerSql} order by score asc limit ?`
          : `select conversation_id, entry_id, workspace_path, role, title, snippet
             from (
               select *, row_number() over (partition by conversation_id order by score asc) as rn
               from (${innerSql})
             )
             where rn = 1
             order by score asc, entry_id desc
             limit ?`
      const rows = await db.all<Record<string, unknown>>(sql, ...params)
      const hits: SessionSearchHit[] = []
      for (const row of rows) {
        const parsed = ftsHitRowSchema.safeParse(row)
        if (!parsed.success) continue
        hits.push({
          conversationId: parsed.data.conversation_id,
          entryId: parsed.data.entry_id,
          workspacePath: parsed.data.workspace_path,
          role: parsed.data.role,
          title: parsed.data.title,
          snippet: parsed.data.snippet,
        })
      }
      return hits
    },
    async readEntries(input) {
      if (!(await hasTable(db, entriesTable))) return []
      const limit = Math.min(Math.max(input.limit ?? 20, 1), 40)
      const pageSize = Math.max(limit, 20)
      let minId = input.startEntryId ?? 0
      const out: Array<{ entryId: number; role: string; text: string }> = []
      for (let page = 0; page < 5 && out.length < limit; page += 1) {
        const rows = await db.all<Record<string, unknown>>(
          `select id, conversation_id, record from ${entriesTable}
           where conversation_id = ? and id >= ?
           order by id asc limit ?`,
          input.conversationId,
          minId,
          pageSize
        )
        if (rows.length === 0) break
        let lastId = minId
        for (const row of rows) {
          if (typeof row.id === 'number' && Number.isInteger(row.id)) lastId = row.id
          const parsed = entryRowSchema.safeParse(row)
          if (!parsed.success) continue
          lastId = parsed.data.id
          if (out.length >= limit) continue
          const extracted = extractIndexedText(parsed.data.record)
          if (!extracted) continue
          out.push({ entryId: parsed.data.id, role: extracted.role, text: extracted.content })
        }
        if (rows.length < pageSize) break
        minId = lastId + 1
      }
      return out
    },
  }
}
