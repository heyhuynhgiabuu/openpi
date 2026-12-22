import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { ActiveDurableContext } from './durableMainCommands'
import { durableSessionPath } from './durablePath'
import { durableSessionTitle } from './durableTitle'
import { truncate } from './sessionEntryUtils'
import type { SessionIndexStore } from './sessionIndex'
import { getSessionWorktree } from './worktreeStore'

export interface AttachConversationParams {
  conversationId: number
  rootConversationId: number
  ownerTaskId?: number | null
  cwd: string
  workspacePath?: string
  parentSessionPath?: string | null
  sessionId: string
  startedAt: string
}

export async function syncDurableSessionRow(
  active: ActiveDurableContext | null,
  getHarness: () => Promise<MultiDurableHarness>,
  sessionIndex: SessionIndexStore,
  onIndexChanged?: () => void
): Promise<void> {
  // Invariant #4: never insert task-owned subagent children into `sessions`.
  if (!active || active.ownerTaskId !== null) return
  const harness = await getHarness()
  const stats = await harness.stats(active.conversationId)
  const sessionPath = durableSessionPath(active.conversationId)
  const wt = active.workspacePath
    ? null
    : await getSessionWorktree(sessionIndex.database, sessionPath)
  await sessionIndex.upsertDurableSession({
    path: sessionPath,
    sessionId: active.sessionId,
    cwd: active.cwd,
    workspacePath: active.workspacePath ?? wt?.rootCwd ?? active.cwd,
    title: durableSessionTitle({
      sessionName: stats.sessionName,
      activeName: active.sessionName,
      storedTitle: sessionIndex.getSessionTitle(sessionPath),
      firstUserText: stats.firstUserText,
    }),
    createdAt: active.startedAt,
    updatedAt: new Date().toISOString(),
    durableConversationId: active.conversationId,
    rootConversationId: active.rootConversationId,
    parentSessionPath: active.parentSessionPath ?? null,
    lastModel: active.model?.id ?? '',
    messageCount: stats.messageCount,
    firstMessage: stats.firstUserText ? truncate(stats.firstUserText, 140) : '',
  })
  onIndexChanged?.()
}
