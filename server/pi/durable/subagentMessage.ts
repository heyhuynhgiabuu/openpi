import { randomUUID } from 'node:crypto'
import type { Context } from '@earendil-works/chord/context'
import type { Harness, Storage } from '@earendil-works/pi-durable'
import type { SendSubagentMessageResult } from '../../../src/lib/ipc/conversationView'
import { conversationIdOf } from './ids'
import { StopSubagentSignal, SubagentRegistryDoc } from './subagentControl'
import { resolveSubagentOwnershipInStore } from './subagentOwnership'

/**
 * Deliver a direct human message (`steer` or `followUp`) to a running/idle background subagent
 * without attaching a parent-wakeup `notify` signal (so human side-chats never trigger
 * `[Background subagent ... completed]` parent wakeups or consume `MAX_SUBAGENT_WAKEUPS`).
 *
 * Refuses foreground `subagent` children and stopped background agents: foreground children live
 * under a non-background `ToolTask` whose ownership stays coupled to parent `Esc` / `waitForIdle`.
 */
export async function sendBackgroundSubagentMessage(
  harness: Harness,
  parentConversationId: number,
  childConversationId: number,
  message: string,
  mode: 'steer' | 'followUp',
  ctx: Context,
  onBeforeSubmit?: (childConversationId: number) => void | Promise<void>
): Promise<SendSubagentMessageResult> {
  const parentId = conversationIdOf(parentConversationId)
  const reg = await harness.snapshot(SubagentRegistryDoc, parentId, ctx)
  const target = Object.values(reg?.agents ?? {}).find(
    (entry) => Number(entry.conversationId) === childConversationId
  )
  if (!target) {
    return {
      sent: false,
      conversationId: childConversationId,
      mode,
      error: 'Direct messaging is only available for persistent background subagents.',
    }
  }
  if (target.status === 'stopped') {
    return {
      sent: false,
      conversationId: childConversationId,
      mode,
      error: `Subagent "${target.name}" has been stopped.`,
    }
  }
  const child = await harness.conversation(target.conversationId, ctx)
  if (!child) {
    return {
      sent: false,
      conversationId: childConversationId,
      mode,
      error: `Subagent conversation #${childConversationId} was not found.`,
    }
  }
  await onBeforeSubmit?.(childConversationId)
  // Re-check registry status and admit atomically in one commit so a concurrent stop cannot race.
  const outcome = await harness.commit(async (tx) => {
    const doc = await tx.doc(SubagentRegistryDoc, parentId)
    const current = Object.values(doc.agents).find(
      (entry) =>
        Number(entry.conversationId) === childConversationId &&
        entry.anchorTaskId === target.anchorTaskId
    )
    if (!current) {
      return {
        sent: false as const,
        conversationId: childConversationId,
        mode,
        error: 'Direct messaging is only available for persistent background subagents.',
      }
    }
    if (current.status === 'stopped') {
      return {
        sent: false as const,
        conversationId: childConversationId,
        mode,
        error: `Subagent "${current.name}" has been stopped.`,
      }
    }
    await child.admit(tx, {
      type: 'input',
      content: message,
      whenBusy: mode,
      requestId: `human-subagent:${randomUUID()}`,
    })
    return { sent: true as const, conversationId: childConversationId, mode }
  }, ctx)
  if (outcome.sent) harness.resume()
  return outcome
}

export async function stopBackgroundSubagent(
  harness: Harness,
  parentConversationId: number,
  selector: { name?: string; childConversationId?: number },
  ctx: Context
): Promise<{ stopped: boolean; name?: string; conversationId?: number }> {
  const parentId = conversationIdOf(parentConversationId)
  const reg = await harness.snapshot(SubagentRegistryDoc, parentId, ctx)
  const target = Object.values(reg?.agents ?? {}).find(
    (e) =>
      (selector.name !== undefined || selector.childConversationId !== undefined) &&
      (selector.name === undefined || e.name === selector.name) &&
      (selector.childConversationId === undefined ||
        Number(e.conversationId) === selector.childConversationId)
  )
  if (!target) return { stopped: false }

  await harness.commit(async (tx) => {
    await tx.signal(target.anchorTaskId, StopSubagentSignal, 'stop', { reason: 'stopped' })
    const doc = await tx.doc(SubagentRegistryDoc, parentId)
    const existing = Object.hasOwn(doc.agents, target.name) ? doc.agents[target.name] : undefined
    if (existing && existing.anchorTaskId === target.anchorTaskId) existing.status = 'stopped'
  }, ctx)
  const child = await harness.conversation(target.conversationId, ctx)
  await child?.abort(ctx, { background: true })
  return { stopped: true, name: target.name, conversationId: Number(target.conversationId) }
}

export function createSubagentRuntimeActions(deps: {
  harness: Harness
  storage: Storage
  workspaceOf: (conversationId: number) => string | null
  childWorkspaces: Map<number, string>
  clearTurnSkipPreApply: (conversationId: number) => Promise<void>
  ctx: Context
}) {
  return {
    resolveSubagentOwnership: (id: number) =>
      resolveSubagentOwnershipInStore(deps.storage, id, deps.ctx),
    stopSubagent: (parentId: number, selector: { name?: string; childConversationId?: number }) =>
      stopBackgroundSubagent(deps.harness, parentId, selector, deps.ctx),
    sendSubagentMessage: (
      parentId: number,
      childId: number,
      message: string,
      mode: 'steer' | 'followUp'
    ): Promise<SendSubagentMessageResult> =>
      sendBackgroundSubagentMessage(
        deps.harness,
        parentId,
        childId,
        message,
        mode,
        deps.ctx,
        async (id) => {
          const ws = deps.workspaceOf(parentId)
          if (ws && !deps.childWorkspaces.has(id)) deps.childWorkspaces.set(id, ws)
          await deps.clearTurnSkipPreApply(id)
        }
      ),
  }
}
