import path from 'node:path'
import {
  createLifecycleSerializer,
  removeActivityEntries,
  withActivityRestoreOnFailure,
} from '../../server/session/activityLifecycle'
import { durableSessionPath } from '../../server/session/durablePath'
import { canonicalizePath } from '../../server/session/sessionEntryUtils'
import { cleanupSessionWorktree, getSessionWorktree } from '../../server/session/worktreeStore'
import { isRegisteredDurableSession } from './registeredConversation'
import type { SessionRpcDeps } from './sessionMethods'
import { RpcError } from './types'

export async function assertAuthorizedDurablePaths(
  deps: SessionRpcDeps,
  paths: readonly string[]
): Promise<number[]> {
  const ids: number[] = []
  for (const sessionPath of paths) {
    const match = /^durable:\/\/([1-9]\d*)$/.exec(sessionPath)
    if (!match) {
      throw new RpcError(400, 'invalid_session_path', 'Only durable session paths allowed')
    }
    const id = Number(match[1])
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new RpcError(400, 'invalid_session_path', 'Invalid durable session id')
    }
    if (!(await isRegisteredDurableSession(deps.sessionIndex, id))) {
      throw new RpcError(404, 'not_found', 'Session not found')
    }
    ids.push(id)
  }
  return ids
}

export interface DurableLifecycleHandlers {
  archive(paths: readonly string[]): Promise<{ updated: number }>
  unarchive(paths: readonly string[]): Promise<{ updated: number }>
  remove(paths: readonly string[]): Promise<{ deleted: number }>
}

export function createDurableLifecycleHandlers(deps: SessionRpcDeps): DurableLifecycleHandlers {
  const serializeLifecycle = createLifecycleSerializer()

  async function abortAndApply(
    paths: readonly string[],
    apply: (notificationPaths: string[]) => Promise<number>,
    after?: (targetIds: readonly number[]) => Promise<void>
  ): Promise<number> {
    return serializeLifecycle(async () => {
      await assertAuthorizedDurablePaths(deps, paths)
      const targetIds = await deps.sessionIndex.listDurableDeletionTargets(paths)
      const targetPathSet = new Set([...paths, ...targetIds.map((id) => durableSessionPath(id))])
      const removedActivityIds = await removeActivityEntries(deps.host, targetIds)
      for (const id of targetIds) {
        await deps.host.abortConversation(id)
        await deps.host.evictGondolinConversation?.(id).catch(() => undefined)
      }
      const changed = await withActivityRestoreOnFailure(
        deps.host,
        targetIds,
        removedActivityIds,
        () => apply([...targetPathSet])
      )
      await deps.onNotificationsChanged().catch(() => undefined)
      await after?.(targetIds)
      deps.onSessionIndexChanged()
      return changed
    })
  }

  return {
    async archive(paths) {
      const updated = await abortAndApply(paths, (notificationPaths) =>
        deps.sessionIndex.markDurableSessionsArchived(
          paths,
          new Date().toISOString(),
          notificationPaths
        )
      )
      return { updated }
    },

    async unarchive(paths) {
      await assertAuthorizedDurablePaths(deps, paths)
      const updated = await deps.sessionIndex.markDurableSessionsArchived(paths, null)
      deps.onSessionIndexChanged()
      return { updated }
    },

    async remove(paths) {
      const deleted = await abortAndApply(
        paths,
        (notificationPaths) =>
          deps.sessionIndex.markDurableSessionsDeleted(
            paths,
            new Date().toISOString(),
            notificationPaths
          ),
        async (targetIds) => {
          const prevWorktrees = new Set<string>()
          for (const dp of paths) {
            const wt = await getSessionWorktree(deps.sessionIndex.database, dp)
            if (wt) {
              prevWorktrees.add(path.resolve(wt.worktreePath))
              prevWorktrees.add(canonicalizePath(wt.worktreePath))
            }
          }
          for (const dp of paths) await cleanupSessionWorktree(deps.sessionIndex.database, dp)
          await deps.sessionIndex.refreshWorktreeRoots()
          for (const wt of prevWorktrees) {
            if (!deps.sessionIndex.isWorkspaceTrusted(wt)) {
              await deps.host.onWorkspaceTrustChanged(wt).catch(() => undefined)
            }
          }
          for (const id of targetIds) deps.onConversationDeleted?.(id)
        }
      )
      return { deleted }
    },
  }
}
