import type { Context } from '@earendil-works/chord/context'
import {
  AssistantEntry,
  SystemEntry,
  type Conversation,
  type Cursor,
  type EntryRecord,
} from '@earendil-works/pi-durable'
import { z } from 'zod'

/**
 * Pure efficiency metrics derived from durable conversation entries:
 * - Prompt cache hit rate (aligned with `electron/session/sessionUsageReads.ts`)
 * - Lifetime assistant turns & tool calls across compactions
 * - Active Turn-0 / system prompt section sizes and declared tool count
 */

const ENTRIES_PAGE_SIZE = 200
const DEFAULT_MAX_PAGES = 20

const systemMessageSchema = z
  .object({
    role: z.literal('system'),
    sections: z.record(z.string(), z.string().nullable()).optional(),
    toolsAdded: z.array(z.object({ name: z.string() }).passthrough()).optional(),
    toolsRemoved: z.array(z.string()).optional(),
  })
  .passthrough()

export interface TurnToolMetrics {
  turns: number
  toolCalls: number
  toolCallsPerTurn: number | null
}

export interface SystemContextSummary {
  systemPromptChars: number | null
  systemSections: Record<string, number>
  declaredToolCount: number | null
}

export function computeCacheHitRate(inputTokens: number, cacheReadTokens: number): number | null {
  const billed = inputTokens + cacheReadTokens
  if (billed <= 0) return null
  return cacheReadTokens / billed
}

/**
 * Page committed history of a conversation in ascending order so lifetime turn/tool counts
 * remain consistent with `UsageDoc` even after context compaction.
 */
export async function collectConversationEntries(
  conversation: Pick<Conversation, 'entries'>,
  ctx: Context,
  maxPages = DEFAULT_MAX_PAGES
): Promise<EntryRecord[]> {
  const out: EntryRecord[] = []
  let cursor: Cursor | undefined
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const page = await conversation.entries({ order: 'ascending' }, ENTRIES_PAGE_SIZE, cursor, ctx)
    out.push(...page.items)
    if (!page.next || page.items.length === 0) break
    cursor = page.next
  }
  return out
}

/** Count assistant turns and `toolCall` blocks across a slice of committed entries. */
export function countTurnsAndTools(entries: readonly EntryRecord[]): TurnToolMetrics {
  let turns = 0
  let toolCalls = 0
  for (const entry of entries) {
    if (!AssistantEntry.is(entry)) continue
    const message = entry.model?.[0]
    if (message?.role !== 'assistant') continue
    turns += 1
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === 'toolCall') toolCalls += 1
    }
  }
  return {
    turns,
    toolCalls,
    toolCallsPerTurn: turns > 0 ? toolCalls / turns : null,
  }
}

/**
 * Replay active `SystemEntry` patches in order (mirroring `pi-durable/dist/harness/prompt.js`)
 * to measure current system-prompt section sizes and active declared tool count.
 */
export function summarizeSystemContext(entries: readonly EntryRecord[]): SystemContextSummary {
  const sections = new Map<string, string>()
  const activeTools = new Set<string>()
  let sawSystem = false

  for (const entry of entries) {
    if (!SystemEntry.is(entry)) continue
    const parsed = systemMessageSchema.safeParse(entry.model?.[0])
    if (!parsed.success) continue
    sawSystem = true
    const msg = parsed.data
    if (msg.sections) {
      for (const [key, value] of Object.entries(msg.sections)) {
        if (value === null) sections.delete(key)
        else sections.set(key, value)
      }
    }
    if (msg.toolsRemoved) {
      for (const name of msg.toolsRemoved) activeTools.delete(name)
    }
    if (msg.toolsAdded) {
      for (const tool of msg.toolsAdded) activeTools.add(tool.name)
    }
  }

  if (!sawSystem) {
    return { systemPromptChars: null, systemSections: {}, declaredToolCount: null }
  }

  const systemSections: Record<string, number> = {}
  let systemPromptChars = 0
  for (const [key, value] of sections) {
    systemSections[key] = value.length
    systemPromptChars += value.length
  }
  return {
    systemPromptChars,
    systemSections,
    declaredToolCount: activeTools.size,
  }
}
