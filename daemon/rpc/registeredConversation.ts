import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { durableSessionPath } from '../../server/session/durablePath'
import type { DurableMainHost } from '../../server/session/durableMainTypes'
import type { SessionIndexStore } from '../../server/session/sessionIndex'

export interface RegisteredSessionCheckOptions {
  readonly requireActive?: boolean
}

export async function isWorkspaceRegistered(
  db: SqliteDatabase,
  workspacePath: string | null | undefined
): Promise<boolean> {
  if (!workspacePath) return false
  const row = await db.get<{ ok: number }>(
    'select 1 as ok from workspaces where path = ? and last_opened_at is not null limit 1',
    workspacePath
  )
  return row !== undefined
}

export async function isRegisteredDurableSession(
  sessionIndex: SessionIndexStore,
  conversationId: number,
  options?: RegisteredSessionCheckOptions
): Promise<boolean> {
  const sessionPath = durableSessionPath(conversationId)
  if (!sessionIndex.isAuthorizedDurableSession(sessionPath)) return false
  if (options?.requireActive && sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)) {
    return false
  }
  return isWorkspaceRegistered(
    sessionIndex.database,
    sessionIndex.getDurableWorkspacePath(sessionPath)
  )
}

export async function isRegisteredDaemonConversation(
  sessionIndex: SessionIndexStore,
  host: Partial<Pick<DurableMainHost, 'authorizeSubagentConversation'>>,
  conversationId: number
): Promise<boolean> {
  const sessionPath = durableSessionPath(conversationId)
  if (sessionIndex.isAuthorizedDurableSession(sessionPath)) {
    return isWorkspaceRegistered(
      sessionIndex.database,
      sessionIndex.getDurableWorkspacePath(sessionPath)
    )
  }
  if (typeof host.authorizeSubagentConversation !== 'function') return false
  const subagent = await host.authorizeSubagentConversation(conversationId).catch(() => null)
  if (!subagent) return false
  const rootPath = durableSessionPath(subagent.rootConversationId)
  if (!sessionIndex.isAuthorizedDurableSession(rootPath)) return false
  return isWorkspaceRegistered(
    sessionIndex.database,
    sessionIndex.getDurableWorkspacePath(rootPath)
  )
}
