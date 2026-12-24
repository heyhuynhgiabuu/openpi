import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import { extractIndexedText } from './sessionSearchText'

const MAX_FORK_DEPTH = 64

const entryRowSchema = z.object({
  id: z.number().int(),
  conversation_id: z.number().int(),
  record: z.string(),
})

const conversationRecordSchema = z.object({
  parent: z
    .object({
      conversationId: z.number().int(),
      at: z.number().int(),
    })
    .optional(),
})

export interface ForkLineageSegment {
  conversationId: number
  upperEntryId?: number
}

export interface ReadEntriesPageResult {
  entries: Array<{ entryId: number; role: string; text: string }>
  nextStartEntryId: number | null
  truncated: boolean
}

export async function resolveForkLineageSegments(
  db: SqliteDatabase,
  conversationsTable: string,
  hasConversationsTable: boolean,
  conversationId: number
): Promise<ForkLineageSegment[]> {
  if (!hasConversationsTable) return [{ conversationId }]
  const segments: ForkLineageSegment[] = []
  const visited = new Set<number>()
  let curId = conversationId
  let upper: number | undefined
  for (let depth = 0; depth < MAX_FORK_DEPTH; depth += 1) {
    if (visited.has(curId)) break
    visited.add(curId)
    segments.push(
      upper !== undefined
        ? { conversationId: curId, upperEntryId: upper }
        : { conversationId: curId }
    )
    const row = await db.get<{ record?: unknown }>(
      `select record from ${conversationsTable} where id = ?`,
      curId
    )
    if (typeof row?.record !== 'string') break
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(row.record)
    } catch {
      break
    }
    const parsed = conversationRecordSchema.safeParse(parsedJson)
    if (!parsed.success || !parsed.data.parent) break
    const { conversationId: parentId, at } = parsed.data.parent
    upper = upper === undefined ? at : Math.min(upper, at)
    curId = parentId
  }
  return segments.reverse()
}

export function buildLineageWhereClause(
  segments: readonly ForkLineageSegment[],
  convCol: string,
  entryCol: string
): { clause: string; params: number[] } {
  const parts: string[] = []
  const params: number[] = []
  for (const seg of segments) {
    if (seg.upperEntryId !== undefined) {
      parts.push(`(${convCol} = ? and ${entryCol} <= ?)`)
      params.push(seg.conversationId, seg.upperEntryId)
    } else {
      parts.push(`(${convCol} = ?)`)
      params.push(seg.conversationId)
    }
  }
  return { clause: `(${parts.join(' or ')})`, params }
}

export async function readSearchEntriesPage(
  db: SqliteDatabase,
  entriesTable: string,
  hasEntriesTable: boolean,
  conversationsTable: string,
  hasConversationsTable: boolean,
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
  const segments = await resolveForkLineageSegments(
    db,
    conversationsTable,
    hasConversationsTable,
    input.conversationId
  )
  const lineage = buildLineageWhereClause(segments, 'conversation_id', 'id')
  let minId = input.startEntryId ?? 0
  const entries: Array<{ entryId: number; role: string; text: string }> = []
  let truncated = false
  let nextStartEntryId: number | null = null
  for (let page = 0; page < 5 && entries.length < limit; page += 1) {
    const rows = await db.all<Record<string, unknown>>(
      `select id, conversation_id, record from ${entriesTable}
       where ${lineage.clause} and id >= ? order by id asc limit ?`,
      ...lineage.params,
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
      const extracted = extractIndexedText(parsed.data.record)
      if (!extracted) continue
      if (entries.length >= limit) {
        hitLimitAt = parsed.data.id
        break
      }
      entries.push({ entryId: parsed.data.id, role: extracted.role, text: extracted.content })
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
