/**
 * Re-opening a stored durable conversation. `openTrackedConversation` overwrites the tracked cwd
 * on every open, so each re-open must pass the folder the conversation actually runs in.
 */
import { isWorktree } from '../git/worktree'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'
import { getSessionWorktree } from './worktreeStore'

/**
 * The session's worktree when one is recorded and still on disk (a branch falls back to its
 * root's worktree), else the session's workspace.
 */
export async function resolveDurableSessionCwd(
  sessionIndex: SessionIndexStore,
  conversationId: number,
  rootConversationId: number
): Promise<string | null> {
  const sessionPath = durableSessionPath(conversationId)
  for (const id of new Set([conversationId, rootConversationId])) {
    const wt = await getSessionWorktree(sessionIndex.database, durableSessionPath(id))
    if (wt && isWorktree(wt.worktreePath)) return wt.worktreePath
  }
  return sessionIndex.getSessionWorkspace(sessionPath)
}

export async function openConversationWithBranches(
  conversationId: number,
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore,
  fallbackCwd: string | null
): Promise<{ cwd: string; rootConversationId: number }> {
  const sessionPath = durableSessionPath(conversationId)
  const rootConversationId =
    sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
  const cwd =
    (await resolveDurableSessionCwd(sessionIndex, conversationId, rootConversationId)) ??
    fallbackCwd ??
    process.cwd()
  const branchConversationIds = await sessionIndex.listDurableBranchIds(rootConversationId)
  await harness.openConversation({ conversationId, cwd, branchConversationIds })
  return { cwd, rootConversationId }
}
