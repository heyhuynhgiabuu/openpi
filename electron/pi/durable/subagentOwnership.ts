/**
 * subagentOwnership.ts — walk the owner chain of a conversation in storage to
 * find the root conversation + owning task. Moved out of multiHarnessOps to
 * keep that module under the file-size budget.
 */
import type { Context } from '@earendil-works/chord/context'
import type { Storage } from '@earendil-works/pi-durable'
import { conversationIdOf } from './ids'

export async function resolveSubagentOwnershipInStore(
  storage: Storage,
  conversationId: number,
  ctx: Context
): Promise<{ rootConversationId: number; ownerTaskId: number } | null> {
  const first = await storage.conversation(conversationIdOf(conversationId), ctx)
  if (!first?.owner) return null
  const ownerTaskId = Number(first.owner.taskId)
  const visited = new Set<number>([conversationId])
  let cursor = Number(first.owner.conversationId)
  for (let depth = 0; depth < 16; depth += 1) {
    if (visited.has(cursor)) return null
    visited.add(cursor)
    const current = await storage.conversation(conversationIdOf(cursor), ctx)
    if (!current) return null
    if (!current.owner) return { rootConversationId: Number(current.id), ownerTaskId }
    cursor = Number(current.owner.conversationId)
  }
  return null
}
