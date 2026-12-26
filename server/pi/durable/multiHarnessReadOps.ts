import type { Context } from '@earendil-works/chord/context'
import type { Models } from '@earendil-works/pi-ai'
import type { Harness } from '@earendil-works/pi-durable'
import type { ConversationViewPatch } from '../../../src/lib/ipc'
import { attachDurableEvents, type EventSink } from './events'
import * as viewOps from './multiHarnessView'
import type { ConversationViewMeta } from './viewProjector'
import { readAll } from './branches'
import { conversationIdOf } from './ids'
import { hydrateBranchConversations, type TrackedConversation } from './multiHarnessOps'
import { loadOlderConversationEntries } from './multiHarnessView'
import { writeSessionTree, type SessionFileHeader } from './sessionFile'
import { buildDurableSessionTrajectory, buildDurableSessionTree } from './sessionMapProjection'

/**
 * Read-only inspection and export helpers for `MultiDurableHarness`.
 */

export async function exportTrackedConversation(
  entry: TrackedConversation,
  targetPath: string,
  header: SessionFileHeader,
  ctx: Context
) {
  return writeSessionTree(targetPath, header, await readAll(entry.branches, ctx))
}

export async function treeForTrackedConversation(
  entry: TrackedConversation,
  sessionPath: string,
  header: SessionFileHeader,
  leafId: string | undefined,
  ctx: Context
) {
  return buildDurableSessionTree({
    sessionPath,
    header,
    histories: await readAll(entry.branches, ctx),
    leafId,
  })
}

export async function trajectoryForTrackedConversation(
  entry: TrackedConversation,
  sessionPath: string,
  header: SessionFileHeader,
  leafId: string | undefined,
  ctx: Context
) {
  return buildDurableSessionTrajectory({
    sessionPath,
    header,
    histories: await readAll(entry.branches, ctx),
    leafId,
  })
}

/** Pure read-only trajectory load without tracking, MCP sync, or `harness.resume()`. */
export async function readConversationTrajectoryOnly(
  harness: Harness,
  conversationId: number,
  sessionPath: string,
  header: SessionFileHeader,
  branchConversationIds: readonly number[] | undefined,
  leafId: string | undefined,
  ctx: Context
) {
  const activeConv = await harness.conversation(conversationIdOf(conversationId), ctx)
  if (!activeConv) throw new Error(`Durable conversation ${conversationId} not found in store`)
  const branches = await hydrateBranchConversations(
    harness,
    activeConv,
    branchConversationIds,
    undefined,
    ctx
  )
  return buildDurableSessionTrajectory({
    sessionPath,
    header,
    histories: await readAll(branches, ctx),
    leafId,
  })
}

export function createReadAndExportActions(
  harness: Harness,
  requireTracked: (id: number) => TrackedConversation,
  ctx: Context
) {
  return {
    exportSession: (id: number, targetPath: string, header: SessionFileHeader) =>
      exportTrackedConversation(requireTracked(id), targetPath, header, ctx),
    getSessionTree: (id: number, sessionPath: string, header: SessionFileHeader, leafId?: string) =>
      treeForTrackedConversation(requireTracked(id), sessionPath, header, leafId, ctx),
    getSessionTrajectory: (
      id: number,
      sessionPath: string,
      header: SessionFileHeader,
      leafId?: string
    ) => trajectoryForTrackedConversation(requireTracked(id), sessionPath, header, leafId, ctx),
    readSessionTrajectory: (
      id: number,
      sp: string,
      hdr: SessionFileHeader,
      bids?: readonly number[],
      lid?: string
    ) => readConversationTrajectoryOnly(harness, id, sp, hdr, bids, lid, ctx),
    loadOlderEntries: (id: number, beforeEntryId: number, limit?: number) =>
      loadOlderConversationEntries(requireTracked(id).conversation, beforeEntryId, ctx, limit),
  }
}

export async function subscribeTrackedEvents(
  entry: TrackedConversation,
  onEvent: EventSink,
  trackStop: (fn: () => Promise<void>) => () => Promise<void>,
  ctx: Context
): Promise<() => Promise<void>> {
  let seenAbort = entry.abortGeneration
  const handle = await attachDurableEvents(entry.conversation, ctx, onEvent, {
    queuedText: entry.queued.textFor,
    consumeAborted: () =>
      entry.abortGeneration === seenAbort ? false : ((seenAbort = entry.abortGeneration), true),
  })
  return trackStop(() => handle.stop())
}

export function snapshotTrackedView(
  harness: Harness,
  entry: TrackedConversation,
  meta: ConversationViewMeta,
  limit: number | undefined,
  models: Models,
  ctx: Context
) {
  return viewOps.snapshotConversationView(
    harness,
    entry.conversation,
    meta,
    entry.queued.textFor,
    ctx,
    limit,
    entry.queued.draftFor,
    models
  )
}

export async function subscribeTrackedView(deps: {
  harness: Harness
  entry: TrackedConversation
  conversationId: number
  getMeta: () => ConversationViewMeta
  listener: (patch: ConversationViewPatch) => void
  onWarn: (error: unknown) => void
  orchRefreshers: Map<number, Set<() => void>>
  trackStop: (fn: () => Promise<void>) => () => Promise<void>
  ctx: Context
  flushMs?: number
  models: Models
}): Promise<() => Promise<void>> {
  const { entry, conversationId, orchRefreshers, trackStop } = deps
  const sub = await viewOps.attachLiveViewSubscription({
    harness: deps.harness,
    conversation: entry.conversation,
    getMeta: deps.getMeta,
    queuedTextFor: entry.queued.textFor,
    queuedDraftFor: entry.queued.draftFor,
    listener: deps.listener,
    onWarn: deps.onWarn,
    ctx: deps.ctx,
    flushMs: deps.flushMs,
    models: deps.models,
  })
  const set = orchRefreshers.get(conversationId) ?? new Set<() => void>()
  set.add(sub.refreshOrchestrator)
  orchRefreshers.set(conversationId, set)
  return trackStop(async () => {
    set.delete(sub.refreshOrchestrator)
    if (set.size === 0) orchRefreshers.delete(conversationId)
    await sub.unsubscribe()
  })
}
