/**
 * durableCommandDeps.ts — builds the `DurableMainCommandDeps` the command
 * dispatcher runs against: pass-through host services plus the branch-attach
 * and reload flows that compose them.
 */
import type { SessionReady } from '../../src/lib/ipc'
import { isLinkedWorktreeOf } from '../git/worktree'
import type { SidecarMessage } from '../pi/hostProtocol'
import type { ActiveDurableContext, DurableMainCommandDeps } from './durableMainCommands'
import type { AttachConversationParams } from './durableMainLifecycle'
import type { DurableMainHostDeps } from './durableMainTypes'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'
import { getSessionWorktree, upsertSessionWorktree } from './worktreeStore'

export interface DurableCommandDepsInput {
  getActive: () => ActiveDurableContext | null
  isClosed: () => boolean
  getHarness: DurableMainCommandDeps['getHarness']
  getModelsRuntime: DurableMainCommandDeps['getModelsRuntime']
  sessionIndex: SessionIndexStore
  host: Pick<DurableMainHostDeps, 'getAgentDir' | 'emitSidecarMessage' | 'log'>
  syncActiveSessionRow: DurableMainCommandDeps['syncActiveSessionRow']
  attach: (params: AttachConversationParams) => Promise<SessionReady>
}

export function createDurableCommandDeps(input: DurableCommandDepsInput): DurableMainCommandDeps {
  const { host, sessionIndex } = input
  const attachBranch = (
    id: number,
    rootId: number,
    cwd: string,
    extra?: { workspacePath?: string; parentSessionPath?: string | null }
  ) =>
    input.attach({
      conversationId: id,
      rootConversationId: rootId,
      cwd,
      workspacePath: extra?.workspacePath,
      parentSessionPath: extra?.parentSessionPath,
      sessionId: `durable-${id}`,
      startedAt: new Date().toISOString(),
    })
  return {
    getActive: input.getActive,
    getHarness: input.getHarness,
    getModelsRuntime: input.getModelsRuntime,
    getAgentDir: host.getAgentDir,
    isWorkspaceTrusted: (cwd: string) => sessionIndex.isWorkspaceTrusted(cwd),
    emitMessage: (message: SidecarMessage) => host.emitSidecarMessage(message),
    log: host.log,
    syncActiveSessionRow: input.syncActiveSessionRow,
    openForkedConversation: async (id, rootId, cwd, parentSessionPath, activeWorkspacePath) => {
      const parentWt = await getSessionWorktree(sessionIndex.database, parentSessionPath)
      const validWt =
        parentWt && isLinkedWorktreeOf(parentWt.worktreePath, parentWt.rootCwd) ? parentWt : null
      const workspacePath = validWt?.rootCwd ?? activeWorkspacePath
      if (validWt) {
        await upsertSessionWorktree(sessionIndex.database, {
          sessionPath: durableSessionPath(id),
          rootCwd: validWt.rootCwd,
          worktreePath: validWt.worktreePath,
          branchName: validWt.branchName,
          createdAt: Date.now(),
        })
      }
      const ready = await attachBranch(id, rootId, cwd, { workspacePath, parentSessionPath })
      if (validWt) {
        await sessionIndex.refreshWorktreeRoots()
        return { ...ready, rootCwd: validWt.rootCwd, worktreeBranch: validWt.branchName }
      }
      return ready
    },
    switchActiveBranch: async (id, rootId, cwd, workspacePath, parentSessionPath) => {
      const ready = await attachBranch(id, rootId, cwd, {
        workspacePath,
        parentSessionPath: parentSessionPath ?? null,
      })
      if (!input.isClosed() && input.getActive()?.conversationId === id) {
        await sessionIndex.setDurableBranchHead(rootId, id)
        host.emitSidecarMessage({ type: 'session_ready', payload: ready })
      }
      return ready
    },
    reloadActive: async () => {
      const active = input.getActive()
      if (!active) throw new Error('No active durable session to reload')
      ;(await input.getHarness()).clearCaches()
      return input.attach({ ...active })
    },
  }
}
