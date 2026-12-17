import type { SessionEntry } from './sessionEntries'
import { contentToText, isRecord, readUsageParts, truncate } from './sessionEntryUtils'

export type UsageTotals = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
}

export function latestModel(entries: SessionEntry[]): string {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry.type === 'model_change') {
      const e = entry as unknown as { modelId?: string }
      if (e.modelId) return e.modelId
    }
  }
  return ''
}

export function latestSessionName(entries: SessionEntry[]): string {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    const name = entry.name
    if (entry.type === 'session_info' && typeof name === 'string' && name.trim()) {
      return name.trim()
    }
  }
  return ''
}

export function firstUserMessageRaw(entries: SessionEntry[]): string {
  for (const entry of entries) {
    if (entry.type !== 'message') continue
    // A truncated or hand-edited file can hold a message entry without a payload.
    const message = entry.message
    if (!isRecord(message)) continue
    if (message.role === 'user') return contentToText(message.content)
  }
  return ''
}

export function firstUserMessage(entries: SessionEntry[]): string {
  return truncate(firstUserMessageRaw(entries), 140)
}

/**
 * Return the type stored for usage-index rows. Pi persists user, assistant,
 * tool-result, and system records under JSONL type `message`, but only an
 * assistant message is a usage turn.
 */
export function usageIndexEntryType(entry: SessionEntry): string {
  if (entry.type !== 'message') return entry.type
  const role =
    isRecord(entry.message) && typeof entry.message.role === 'string' ? entry.message.role : null
  switch (role) {
    case 'assistant':
      return 'message'
    case 'system':
      return 'system'
    case 'user':
      return 'user'
    case 'toolResult':
      return 'tool_result'
    default:
      return 'message_metadata'
  }
}

/** Count persisted messages that belong to the visible conversation, not Pi's system metadata. */
export function conversationMessageCount(entries: SessionEntry[]): number {
  return entries.filter((entry) => {
    if (entry.type !== 'message') return false
    const message = entry.message
    return !isRecord(message) || message.role !== 'system'
  }).length
}

export function usageTotals(entries: SessionEntry[]): UsageTotals {
  const totals: UsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
  }

  const add = (usage: Record<string, unknown>): void => {
    const parts = readUsageParts(usage)
    totals.inputTokens += parts.inputTokens
    totals.outputTokens += parts.outputTokens
    totals.cacheReadTokens += parts.cacheReadTokens
    totals.cacheWriteTokens += parts.cacheWriteTokens
    totals.cost += parts.cost
  }

  for (const entry of entries) {
    // Pi records the summarization call's usage on the entry itself, and the
    // session format counts it in the session totals. A compaction's
    // `retainedTail` holds copies of entries counted separately, so only the
    // entry-level usage is added here.
    if (entry.type === 'compaction' || entry.type === 'branch_summary') {
      if (isRecord(entry.usage)) add(entry.usage)
      continue
    }
    // Pi 0.86 appends model-attributed usage outside any assistant message
    // (cache warming). Mirrors Pi's getSessionStats: the entry's usage exists
    // only here, so counting it adds no double counting.
    if (entry.type === 'usage') {
      if (isRecord(entry.usage)) add(entry.usage)
      continue
    }
    if (entry.type !== 'message') continue
    const message = entry.message
    if (!isRecord(message)) continue
    // Pi's getSessionStats adds a toolResult's nested usage (LLM work a tool
    // performed) to the session totals too, so mirror it here.
    if (message.role !== 'assistant' && message.role !== 'toolResult') continue
    if (isRecord(message.usage)) add(message.usage)
  }

  return totals
}
