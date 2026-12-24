import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import { extractIndexedText } from './sessionSearchText'

const entryRowSchema = z.object({
  id: z.number().int(),
  conversation_id: z.number().int(),
  record: z.string(),
})

export interface ReadEntriesPageResult {
  entries: Array<{ entryId: number; role: string; text: string }>
  nextStartEntryId: number | null
  truncated: boolean
}

export async function readSearchEntriesPage(
  db: SqliteDatabase,
  entriesTable: string,
  hasEntriesTable: boolean,
  input: {
    conversationId: number
    startEntryId?: number
    limit?: number
  }
): Promise<ReadEntriesPageResult> {
  if (!hasEntriesTable) {
    return { entries: [], nextStartEntryId: null, truncated: false }
  }
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 40)
  const pageSize = Math.max(limit, 20)
  let minId = input.startEntryId ?? 0
  const entries: Array<{ entryId: number; role: string; text: string }> = []
  let truncated = false
  let nextStartEntryId: number | null = null
  for (let page = 0; page < 5 && entries.length < limit; page += 1) {
    const rows = await db.all<Record<string, unknown>>(
      `select id, conversation_id, record from ${entriesTable}
       where conversation_id = ? and id >= ? order by id asc limit ?`,
      input.conversationId,
      minId,
      pageSize + 1
    )
    if (rows.length === 0) break
    const hasMoreRows = rows.length > pageSize
    const pageRows = hasMoreRows ? rows.slice(0, pageSize) : rows
    let lastId = minId
    let hitLimitAt: number | null = null
    for (const row of pageRows) {
      if (typeof row.id === 'number' && Number.isInteger(row.id)) lastId = row.id
      const parsed = entryRowSchema.safeParse(row)
      if (!parsed.success) continue
      lastId = parsed.data.id
      if (entries.length >= limit) {
        hitLimitAt = parsed.data.id
        break
      }
      const extracted = extractIndexedText(parsed.data.record)
      if (extracted) {
        entries.push({ entryId: parsed.data.id, role: extracted.role, text: extracted.content })
      }
    }
    if (hitLimitAt !== null) {
      truncated = true
      nextStartEntryId = hitLimitAt
      break
    }
    if (!hasMoreRows) break
    minId = lastId + 1
    if (entries.length >= limit || page === 4) {
      truncated = true
      nextStartEntryId = minId
      break
    }
  }
  return { entries, nextStartEntryId, truncated }
}
