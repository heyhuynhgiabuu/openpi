import type { Context } from '@earendil-works/chord/context'
import type { Conversation, ConversationView, Harness, TaskGraph } from '@earendil-works/pi-durable'
import type {
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  OpenPiConversationEntry,
  OpenPiConversationView,
} from '../../../src/lib/ipc'
import { entryIdOf } from './ids'
import { projectEntryRecord } from './viewEntryProjection'
import {
  createConversationDeltaBroadcaster,
  projectConversationView,
  type ConversationDeltaBroadcaster,
  type ConversationViewMeta,
} from './viewProjector'

/**
 * View snapshot, backward pagination, and live `chord/delta` broadcaster helpers for
 * `MultiDurableHarness`. Zero `electron` or legacy SDK imports.
 */

const DEFAULT_OLDER_LIMIT = 50

export async function snapshotConversationView(
  harness: Harness,
  conversation: Conversation,
  meta: ConversationViewMeta,
  queuedTextFor: (submissionId: number) => string | undefined,
  ctx: Context,
  limit?: number
): Promise<OpenPiConversationView> {
  const watch = await conversation.watch(ctx, limit ? { min: limit } : undefined)
  try {
    const view = watch.value
    const graphWatch = await harness.watchTaskGraph(ctx)
    let taskGraph: TaskGraph | undefined
    try {
      taskGraph = graphWatch.value
    } finally {
      await graphWatch.stop().catch(() => undefined)
    }
    return projectConversationView({
      conversationView: view,
      taskGraph,
      meta,
      queuedTextFor,
    })
  } finally {
    await watch.stop().catch(() => undefined)
  }
}

export async function loadOlderConversationEntries(
  conversation: Conversation,
  beforeEntryId: number,
  ctx: Context,
  limit = DEFAULT_OLDER_LIMIT
): Promise<ConversationViewLoadOlderResult> {
  if (beforeEntryId <= 1) {
    return { entries: [], hasMoreBefore: false, beforeEntryId: null }
  }
  const safeLimit = Math.max(1, Math.min(limit, 200))
  const page = await conversation.entries(
    { maxEntryId: entryIdOf(beforeEntryId - 1), order: 'descending' },
    safeLimit + 1,
    undefined,
    ctx
  )
  const hasMoreBefore = page.items.length > safeLimit
  const slice = page.items.slice(0, safeLimit).reverse()
  const entries: OpenPiConversationEntry[] = []
  for (const record of slice) {
    const projected = projectEntryRecord(record)
    if (projected) entries.push(projected)
  }
  const oldestRecord = slice[0]
  return {
    entries,
    hasMoreBefore,
    beforeEntryId: hasMoreBefore && oldestRecord ? Number(oldestRecord.id) : null,
  }
}

export interface LiveViewSubscription {
  unsubscribe(): Promise<void>
}

export async function attachLiveViewSubscription(params: {
  harness: Harness
  conversation: Conversation
  getMeta: () => ConversationViewMeta
  queuedTextFor: (submissionId: number) => string | undefined
  listener: (patch: ConversationViewPatch) => void
  onWarn: (error: unknown) => void
  ctx: Context
  flushMs?: number
}): Promise<LiveViewSubscription> {
  const { harness, conversation, getMeta, queuedTextFor, listener, onWarn, ctx, flushMs } = params
  const [convWatch, graphWatch] = await Promise.all([
    conversation.watch(ctx),
    harness.watchTaskGraph(ctx),
  ])

  let latestView: ConversationView = convWatch.value
  let latestGraph: TaskGraph = graphWatch.value

  const project = (): OpenPiConversationView =>
    projectConversationView({
      conversationView: latestView,
      taskGraph: latestGraph,
      meta: getMeta(),
      queuedTextFor,
    })

  const broadcaster: ConversationDeltaBroadcaster = createConversationDeltaBroadcaster(project(), {
    flushMs,
  })
  const removeListener = broadcaster.subscribe(listener)

  let stopped = false
  convWatch.start(async (call) => {
    if (stopped || call.kind !== 'value') return
    try {
      latestView = call.value
      broadcaster.update(project())
    } catch (err) {
      onWarn(err)
    }
  })
  graphWatch.start(async (call) => {
    if (stopped || call.kind !== 'value') return
    try {
      latestGraph = call.value
      broadcaster.update(project())
    } catch (err) {
      onWarn(err)
    }
  })

  return {
    async unsubscribe(): Promise<void> {
      if (stopped) return
      stopped = true
      removeListener()
      broadcaster.close()
      await Promise.all([
        convWatch.stop().catch(() => undefined),
        graphWatch.stop().catch(() => undefined),
      ])
    },
  }
}
