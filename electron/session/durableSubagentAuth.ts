import type { AbortSubmissionResult } from '../../src/lib/ipc'
import { isWorktree } from '../git/worktree'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'
import { getSessionWorktree } from './worktreeStore'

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
  const wt = await getSessionWorktree(sessionIndex.database, rootPath)
  const cwd =
    (wt && isWorktree(wt.worktreePath) ? wt.worktreePath : null) ??
    (await sessionIndex.getSessionWorkspace(rootPath)) ??
    fallbackCwd ??
    process.cwd()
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

export async function sendAuthorizedSubagentMessage(
  parentConversationId: number,
  childConversationId: number,
  message: string,
  mode: 'steer' | 'followUp',
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore
) {
  const parentPath = durableSessionPath(parentConversationId)
  if (!sessionIndex.isAuthorizedDurableSession(parentPath)) {
    throw new Error(`Unauthorized durable parent session: ${parentPath}`)
  }
  const auth = await authorizeDurableSubagent(childConversationId, harness, sessionIndex, null)
  if (!auth || auth.rootConversationId !== parentConversationId) {
    throw new Error(`Unauthorized durable subagent conversation: ${childConversationId}`)
  }
  await harness.openConversation({ conversationId: parentConversationId, cwd: auth.cwd })
  return harness.sendSubagentMessage(parentConversationId, childConversationId, message, mode)
}

export function createAuthorizedSubagentHandlers(deps: {
  getHarness: () => Promise<MultiDurableHarness>
  sessionIndex: SessionIndexStore
  getActiveCwd: () => string | null
  getActiveConversationId?: () => number | null
}) {
  return {
    abortSubmission: async (
      conversationId: number,
      submissionId: number
    ): Promise<AbortSubmissionResult> => {
      if (deps.getActiveConversationId?.() !== conversationId) return { status: 'not_found' }
      return (await deps.getHarness()).abortSubmission(conversationId, submissionId)
    },
    authorizeSubagentConversation: async (id: number) =>
      authorizeDurableSubagent(id, await deps.getHarness(), deps.sessionIndex, deps.getActiveCwd()),
    stopSubagent: async (
      parentId: number,
      selector: { name?: string; childConversationId?: number }
    ) => stopAuthorizedSubagent(parentId, selector, await deps.getHarness(), deps.sessionIndex),
    sendSubagentMessage: async (
      parentId: number,
      childId: number,
      message: string,
      mode: 'steer' | 'followUp'
    ) =>
      sendAuthorizedSubagentMessage(
        parentId,
        childId,
        message,
        mode,
        await deps.getHarness(),
        deps.sessionIndex
      ),
  }
}
