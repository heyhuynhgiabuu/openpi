import type { Context } from '@earendil-works/chord/context'
import type { Message } from '@earendil-works/pi-ai'
import {
  AssistantEntry,
  CompactionEntry,
  ToolResultEntry,
  UserEntry,
  type Conversation,
  type EntryId,
} from '@earendil-works/pi-durable'
import { wrapSummary } from './text'

export type ImportedTimelineItem =
  | {
      kind: 'message'
      sourceId?: string
      role: 'user' | 'assistant' | 'toolResult' | 'system'
      message: Message
    }
  | {
      kind: 'compaction'
      sourceId?: string
      summary: string
      timestamp: number
      firstKeptEntryId?: string
    }

/**
 * Commit parsed JSONL v3 timeline items directly into a durable conversation in one atomic
 * transaction so `user`, `assistant`, `toolResult`, and `compaction` entries survive import
 * intact without triggering model generation.
 */
export async function commitImportedTimeline(
  conversation: Conversation,
  timeline: readonly ImportedTimelineItem[],
  skipped: string[],
  context: Context
): Promise<void> {
  const toCommit: ImportedTimelineItem[] = []
  for (const item of timeline) {
    if (item.kind === 'message' && item.role === 'system') {
      skipped.push('entry kind for role "system" has no durable equivalent')
      continue
    }
    toCommit.push(item)
  }
  if (toCommit.length === 0) return

  await conversation.commit(async (tx) => {
    const sourceToDurableId = new Map<string, EntryId>()
    for (const item of toCommit) {
      let committedId: EntryId | undefined
      if (item.kind === 'compaction') {
        const keptHead =
          item.firstKeptEntryId !== undefined
            ? sourceToDurableId.get(item.firstKeptEntryId)
            : undefined
        const record = await tx.appendEntry(CompactionEntry, conversation.id, {
          model: [
            {
              role: 'user',
              content: [{ type: 'text', text: wrapSummary(item.summary) }],
              timestamp: item.timestamp,
            },
          ],
          data: { reason: 'manual' },
          head: keptHead ?? 'self',
        })
        committedId = record.id
      } else if (item.role === 'user') {
        const record = await tx.appendEntry(UserEntry, conversation.id, {
          model: [item.message],
        })
        committedId = record.id
      } else if (item.role === 'assistant') {
        const record = await tx.appendEntry(AssistantEntry, conversation.id, {
          model: [item.message],
        })
        committedId = record.id
      } else if (item.role === 'toolResult') {
        const record = await tx.appendEntry(ToolResultEntry, conversation.id, {
          model: [item.message],
          data: { diagnostics: [] },
        })
        committedId = record.id
      }
      if (item.sourceId !== undefined && committedId !== undefined) {
        sourceToDurableId.set(item.sourceId, committedId)
      }
    }
  }, context)
}
