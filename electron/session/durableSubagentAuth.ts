import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'

/** Strict Invariant #4 authorization & stop helpers for durable subagent child conversations. */

export async function authorizeDurableSubagent(
  conversationId: number,
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore,
  fallbackCwd: string | null
): Promise<{ rootConversationId: number; ownerTaskId: number; cwd: string } | null> {
  const owned = await harness.resolveSubagentOwnership(conversationId)
  if (!owned) return null
  const rootPath = durableSessionPath(owned.rootConversationId)
  if (!sessionIndex.isAuthorizedDurableSession(rootPath)) return null
  const cwd = (await sessionIndex.getSessionWorkspace(rootPath)) ?? fallbackCwd ?? process.cwd()
  return { rootConversationId: owned.rootConversationId, ownerTaskId: owned.ownerTaskId, cwd }
}

export async function stopAuthorizedSubagent(
  parentConversationId: number,
  selector: { name?: string; childConversationId?: number },
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore
) {
  const parentPath = durableSessionPath(parentConversationId)
  if (!sessionIndex.isAuthorizedDurableSession(parentPath)) {
    throw new Error(`Unauthorized durable parent session: ${parentPath}`)
  }
  return harness.stopSubagent(parentConversationId, selector)
}
