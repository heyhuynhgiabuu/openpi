/**
 * Re-opening a stored durable conversation. `openTrackedConversation` overwrites the tracked cwd
 * on every open, so each re-open must pass the folder the conversation actually runs in.
 */
import { isWorktree } from '../git/worktree'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { durableSessionPath } from './durablePath'
import { durableSessionTitle } from './durableTitle'
import { truncate } from './sessionEntryUtils'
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

/**
 * Open an authorized, non-archived durable session in `harness` without attaching it to the
 * foreground UI (used when a rehydrated durable gate opens or resolves after app restart).
 */
export async function ensureAuthorizedConversationOpen(
  conversationId: number,
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore
): Promise<boolean> {
  const sessionPath = durableSessionPath(conversationId)
  if (
    !sessionIndex.isAuthorizedDurableSession(sessionPath) ||
    sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
  ) {
    return false
  }
  if (harness.listOpenConversationIds().includes(conversationId)) return true
  const rootConversationId =
    sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
  const cwd = await resolveDurableSessionCwd(sessionIndex, conversationId, rootConversationId)
  if (!cwd) return false
  const branchConversationIds = await sessionIndex.listDurableBranchIds(rootConversationId)
  await harness.openConversation({ conversationId, cwd, branchConversationIds })
  return true
}

/**
 * Sync the `sessions` index row after a background durable run settles (e.g. a rehydrated gate
 * approved before opening the session in the sidebar). Preserves Invariant #4 by refusing
 * unauthorized/subagent/archived/deleted conversations.
 */
export async function syncDurableBackgroundSessionRow(
  conversationId: number,
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore,
  onIndexChanged?: () => void
): Promise<void> {
  const sessionPath = durableSessionPath(conversationId)
  if (
    !sessionIndex.isAuthorizedDurableSession(sessionPath) ||
    sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath) ||
    !harness.listOpenConversationIds().includes(conversationId)
  ) {
    return
  }
  const rootConversationId =
    sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
  const cwd = await resolveDurableSessionCwd(sessionIndex, conversationId, rootConversationId)
  if (!cwd) return
  const existing = await sessionIndex.database.get<{
    session_id: string | null
    created_at: string | null
    last_model: string | null
  }>('select session_id, created_at, last_model from sessions where path = ?', sessionPath)
  const [stats, agent] = await Promise.all([
    harness.stats(conversationId),
    harness.agentState(conversationId).catch(() => null),
  ])
  if (sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)) return
  const now = new Date().toISOString()
  await sessionIndex.upsertDurableSession({
    path: sessionPath,
    sessionId: existing?.session_id ?? `durable-${conversationId}`,
    cwd,
    workspacePath: sessionIndex.getDurableWorkspacePath(sessionPath) ?? cwd,
    title: durableSessionTitle({
      sessionName: stats.sessionName,
      activeName: null,
      storedTitle: sessionIndex.getSessionTitle(sessionPath),
      firstUserText: stats.firstUserText,
    }),
    createdAt: existing?.created_at ?? now,
    updatedAt: now,
    durableConversationId: conversationId,
    rootConversationId,
    lastModel: agent?.model?.modelId ?? existing?.last_model ?? '',
    messageCount: stats.messageCount,
    firstMessage: stats.firstUserText ? truncate(stats.firstUserText, 140) : '',
  })
  onIndexChanged?.()
}
