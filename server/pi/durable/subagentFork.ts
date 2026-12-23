import type { ConversationId, Cursor, EntryId, EntryRecord, Tx } from '@earendil-works/pi-durable'

const MAX_FORK_SCAN_PAGES = 10
const FORK_SCAN_PAGE_SIZE = 50

function entryHasToolCallId(entry: EntryRecord, callId: string): boolean {
  if (!entry.model) return false
  for (const message of entry.model) {
    if (!message || typeof message !== 'object') continue
    const msg = message as { role?: unknown; content?: unknown }
    if (msg.role !== 'assistant' || !Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      if (!part || typeof part !== 'object') continue
      const block = part as { type?: unknown; id?: unknown }
      if (block.type === 'toolCall' && block.id === callId) return true
    }
  }
  return false
}

function entryHasAssistantToolCalls(entry: EntryRecord): boolean {
  if (!entry.model) return false
  for (const message of entry.model) {
    if (!message || typeof message !== 'object') continue
    const msg = message as { role?: unknown; content?: unknown }
    if (msg.role !== 'assistant' || !Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      if (!part || typeof part !== 'object') continue
      const block = part as { type?: unknown }
      if (block.type === 'toolCall') return true
    }
  }
  return false
}

/**
 * Selects a concrete visible entry strictly BEFORE the parent assistant turn carrying the
 * invoking `subagent` `toolCall` (`callId`), so the forked child never inherits a dangling
 * unresolved `toolCall` (including when parallel sibling `subagent` calls share the same turn).
 *
 * Returns `undefined` when no safe prior entry exists, allowing the caller to fall back cleanly
 * to a fresh child conversation.
 */
export async function findSafeSubagentForkEntry(
  tx: Tx,
  parentConversationId: ConversationId,
  callId: string
): Promise<EntryId | undefined> {
  let cursor: Cursor | undefined
  let callEntryId: EntryId | undefined
  let candidate: EntryId | undefined
  let latestHeadEntryId: EntryId | undefined

  for (let pageIndex = 0; pageIndex < MAX_FORK_SCAN_PAGES; pageIndex += 1) {
    const page = await tx.scanEntries(
      { conversationId: parentConversationId, order: 'descending' },
      FORK_SCAN_PAGE_SIZE,
      cursor
    )
    for (const entry of page.items) {
      if (entry.head !== undefined && latestHeadEntryId === undefined) {
        latestHeadEntryId = entry.id
      }
      if (callEntryId === undefined) {
        if (entryHasToolCallId(entry, callId)) {
          callEntryId = entry.id
        }
        continue
      }
      if (entry.id >= callEntryId) continue
      // Skip any assistant entry carrying unresolved tool calls; pick the newest prior safe entry.
      if (candidate === undefined && !entryHasAssistantToolCalls(entry)) {
        candidate = entry.id
        return candidate
      }
    }
    if (!page.next || page.items.length === 0) break
    cursor = page.next
  }

  if (candidate !== undefined) return candidate
  if (
    callEntryId !== undefined &&
    latestHeadEntryId !== undefined &&
    latestHeadEntryId < callEntryId
  ) {
    return latestHeadEntryId
  }
  return undefined
}
