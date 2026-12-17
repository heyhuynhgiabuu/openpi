import type { Context } from '@earendil-works/chord/context'
import type { Harness, Storage } from '@earendil-works/pi-durable'
import { conversationIdOf } from './ids'
import type { TrackedConversation } from './multiHarnessOps'
import { SubagentRegistryDoc } from './subagentControl'
import { collectOwnedConversationIds } from './subagentOwnership'

/**
 * Durable lifecycle abort & startup pre-abort helpers for archived/deleted sessions.
 * Zero `electron` imports.
 */

export async function markSubagentsStoppedInRegistry(
  harness: Harness,
  conversationIds: readonly number[],
  ctx: Context
): Promise<void> {
  const uniqueIds = [...new Set(conversationIds)]
  for (const id of uniqueIds) {
    const convId = conversationIdOf(id)
    const reg = await harness.snapshot(SubagentRegistryDoc, convId, ctx)
    if (!reg || !Object.values(reg.agents).some((entry) => entry.status === 'running')) continue
    await harness.commit(async (tx) => {
      const doc = await tx.doc(SubagentRegistryDoc, convId)
      for (const entry of Object.values(doc.agents)) {
        if (entry.status === 'running') entry.status = 'stopped'
      }
    }, ctx)
  }
}

/**
 * Mark live tasks & queued submissions belonging to archived/deleted conversations (and all
 * multi-hop owned subagent descendants) as aborted WITHOUT calling `harness.resume()`.
 * Must run before `rehydratePendingGates()` so sleeping gates of inactive sessions are pruned.
 */
export async function preAbortInactiveConversations(
  harness: Harness,
  storage: Storage,
  inactiveConversationIds: readonly number[],
  ctx: Context
): Promise<void> {
  if (inactiveConversationIds.length === 0) return

  const inactiveSet = new Set<number>(inactiveConversationIds)
  for (const id of inactiveConversationIds) {
    const descendants = await collectOwnedConversationIds(storage, conversationIdOf(id), ctx)
    for (const childId of descendants) inactiveSet.add(Number(childId))
  }

  const inspection = await harness.inspect(ctx)
  for (const sub of inspection.submissions) {
    if (sub.status === 'queued' && inactiveSet.has(Number(sub.conversationId))) {
      await harness.abortSubmission(sub.id, ctx, sub.conversationId).catch(() => undefined)
    }
  }
  for (const { record } of inspection.tasks) {
    if (
      inactiveSet.has(Number(record.conversationId)) &&
      (!record.abortRequested || record.abortReason !== undefined)
    ) {
      await harness.abortTask(record.id, ctx).catch(() => undefined)
    }
  }
  await markSubagentsStoppedInRegistry(harness, [...inactiveSet], ctx)
}

export interface LifecycleAbortDeps {
  harness: Harness
  storage: Storage
  tracked: Map<number, TrackedConversation>
  clearTurnSkipPreApply: (id: number) => Promise<void>
  prunePendingGates: (ctx: Context) => Promise<unknown>
  ctx: Context
}

export async function initLifecycleAbort(
  harness: Harness,
  options: {
    storage: Storage
    listInactiveConversationIds?: () => Promise<number[]> | number[]
  },
  tracked: Map<number, TrackedConversation>,
  env: {
    permissions: { clearTurnSkipPreApply: (id: number) => Promise<void> }
    uiGate: {
      prunePendingGates: (ctx: Context) => Promise<unknown>
      rehydratePendingGates: (ctx: Context) => Promise<unknown>
    }
  },
  ctx: Context
) {
  const inactiveIds = options.listInactiveConversationIds
    ? await options.listInactiveConversationIds()
    : []
  await preAbortInactiveConversations(harness, options.storage, inactiveIds, ctx)
  await env.uiGate.rehydratePendingGates(ctx)
  return createLifecycleAbortHandler({
    harness,
    storage: options.storage,
    tracked,
    clearTurnSkipPreApply: env.permissions.clearTurnSkipPreApply,
    prunePendingGates: env.uiGate.prunePendingGates,
    ctx,
  })
}

/**
 * Abort a conversation and its full multi-hop foreground + background subagent tree for
 * lifecycle teardown (`ARCHIVE_SESSIONS`, `DELETE_SESSION`, `DELETE_SESSIONS`).
 * Works whether or not the conversation is currently tracked in RAM, and avoids waking
 * a paused scheduler.
 */
export function createLifecycleAbortHandler(deps: LifecycleAbortDeps) {
  return (conversationId: number, options?: { background?: boolean }): Promise<void> =>
    abortConversationForLifecycle(deps, conversationId, options)
}

export async function abortConversationForLifecycle(
  deps: LifecycleAbortDeps,
  conversationId: number,
  options?: { background?: boolean }
): Promise<void> {
  const { harness, storage, tracked, clearTurnSkipPreApply, prunePendingGates, ctx } = deps
  const entry = tracked.get(conversationId)
  if (options?.background !== true) {
    if (!entry) throw new Error(`Durable conversation ${conversationId} is not open`)
    entry.abortGeneration += 1
    await entry.conversation.abort(ctx)
    await clearTurnSkipPreApply(conversationId)
    await prunePendingGates(ctx).catch(() => undefined)
    return
  }
  if (entry) entry.abortGeneration += 1

  const conv =
    entry?.conversation ?? (await harness.conversation(conversationIdOf(conversationId), ctx))
  if (!conv) {
    await prunePendingGates(ctx).catch(() => undefined)
    return
  }

  const childIds = await collectOwnedConversationIds(storage, conv.id, ctx)
  const treeIds = [conversationId, ...childIds.map(Number)]

  const { scheduling } = await harness.inspect(ctx)
  if (scheduling === 'running') {
    await conv.abort(ctx, { background: true })
  } else {
    await preAbortInactiveConversations(harness, storage, [conversationId], ctx)
  }

  await markSubagentsStoppedInRegistry(harness, treeIds, ctx)
  await clearTurnSkipPreApply(conversationId)
  await prunePendingGates(ctx).catch(() => undefined)
}
