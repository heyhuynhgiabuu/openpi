/**
 * durableCommandDeps.ts — builds the `DurableMainCommandDeps` the command
 * dispatcher runs against: pass-through host services plus the branch-attach
 * and reload flows that compose them.
 */
import type { SessionReady } from '../../src/lib/ipc'
import type { SidecarMessage } from '../pi/hostProtocol'
import type { ActiveDurableContext, DurableMainCommandDeps } from './durableMainCommands'
import type { AttachConversationParams } from './durableMainLifecycle'
import type { DurableMainHostDeps } from './durableMainTypes'
import type { SessionIndexStore } from './sessionIndex'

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
  const attachBranch = (id: number, rootId: number, cwd: string) =>
    input.attach({
      conversationId: id,
      rootConversationId: rootId,
      cwd,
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
    openForkedConversation: attachBranch,
    switchActiveBranch: async (id, rootId, cwd) => {
      const ready = await attachBranch(id, rootId, cwd)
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
