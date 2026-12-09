import type { Context } from '@earendil-works/chord/context'
import {
  defineDoc,
  defineSignal,
  defineTask,
  type ConversationId,
  type Harness,
  type TaskId,
} from '@earendil-works/pi-durable'
import { obj, str } from '@earendil-works/pi-schema'
import { conversationIdOf } from './ids'

export type BackgroundSubagentEntry = {
  name: string
  conversationId: ConversationId
  anchorTaskId: TaskId
  spawnTaskId: TaskId
  preset: string | null
  status: 'running' | 'stopped'
  startedAt?: number
}

export type SubagentRegistryState = {
  agents: Record<string, BackgroundSubagentEntry>
}

/** Conversation-scoped registry of background subagents spawned by this conversation. */
export const SubagentRegistryDoc = defineDoc<SubagentRegistryState>({
  kind: 'openpi.subagents.registry',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ agents: {} }),
  checkpointWhen: () => false,
})

export const StopSubagentSignal = defineSignal({
  name: 'openpi.subagent.stop',
  version: 1,
  schema: obj({ reason: str() }),
})

/**
 * Long-lived background anchor task owning a background subagent's child conversation so
 * aborting the parent conversation does not kill background subagents unless explicitly stopped.
 */
export const SubagentAnchorTask = defineTask<{ name: string }, { phase: 'parked' }, null>({
  name: 'openpi.subagent.anchor',
  version: 1,
  initial: () => ({ phase: 'parked' }),
  phases: {
    parked: async (_task, runtime, context) => {
      const stopSignal = await runtime.readSignal(StopSubagentSignal, 'stop', context)
      if (stopSignal?.kind === 'value') {
        await runtime.commit(
          () => ({ status: 'terminal', outcome: { status: 'completed', result: null } }),
          context
        )
        return
      }
      await runtime.commit(
        () => ({
          status: 'sleeping',
          signals: [StopSubagentSignal.key('stop')],
          checkpoint: { phase: 'parked' },
        }),
        context
      )
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
})

export async function stopBackgroundSubagent(
  harness: Harness,
  parentConversationId: number,
  selector: { name?: string; childConversationId?: number },
  ctx: Context
): Promise<{ stopped: boolean; name?: string; conversationId?: number }> {
  const parentId = conversationIdOf(parentConversationId)
  const reg = await harness.snapshot(SubagentRegistryDoc, parentId, ctx)
  const entries = Object.values(reg?.agents ?? {})
  const target = entries.find((e) => {
    if (selector.name !== undefined && e.name !== selector.name) return false
    if (
      selector.childConversationId !== undefined &&
      Number(e.conversationId) !== selector.childConversationId
    ) {
      return false
    }
    return selector.name !== undefined || selector.childConversationId !== undefined
  })
  if (!target) return { stopped: false }

  const child = await harness.conversation(target.conversationId, ctx)
  await child?.abort(ctx, { background: true })
  await harness.commit(async (tx) => {
    await tx.signal(target.anchorTaskId, StopSubagentSignal, 'stop', { reason: 'stopped' })
    const doc = await tx.doc(SubagentRegistryDoc, parentId)
    const existing = Object.hasOwn(doc.agents, target.name) ? doc.agents[target.name] : undefined
    if (existing) existing.status = 'stopped'
  }, ctx)
  return { stopped: true, name: target.name, conversationId: Number(target.conversationId) }
}
