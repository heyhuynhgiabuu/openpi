import type { Context } from '@earendil-works/chord/context'
import type { Message } from '@earendil-works/pi-ai'
import {
  AssistantEntry,
  CompactionEntry,
  ToolResultEntry,
  UserEntry,
  type Conversation,
} from '@earendil-works/pi-durable'

export type ImportedTimelineItem =
  | { kind: 'message'; role: 'user' | 'assistant' | 'toolResult' | 'system'; message: Message }
  | { kind: 'compaction'; summary: string; timestamp: number }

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
    for (const item of toCommit) {
      if (item.kind === 'compaction') {
        await tx.appendEntry(CompactionEntry, conversation.id, {
          model: [
            {
              role: 'user',
              content: [{ type: 'text', text: item.summary }],
              timestamp: item.timestamp,
            },
          ],
          data: { reason: 'manual' },
          head: 'self',
        })
        continue
      }
      if (item.role === 'user') {
        await tx.appendEntry(UserEntry, conversation.id, { model: [item.message] })
      } else if (item.role === 'assistant') {
        await tx.appendEntry(AssistantEntry, conversation.id, { model: [item.message] })
      } else if (item.role === 'toolResult') {
        await tx.appendEntry(ToolResultEntry, conversation.id, {
          model: [item.message],
          data: { diagnostics: [] },
        })
      }
    }
  }, context)
}
