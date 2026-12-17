import type { Context } from '@earendil-works/chord/context'
import type {
  Conversation,
  ConversationView,
  DocumentWatch,
  Harness,
  TaskGraph,
} from '@earendil-works/pi-durable'
import type {
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  OpenPiConversationEntry,
  OpenPiConversationView,
} from '../../../src/lib/ipc'
import { entryIdOf } from './ids'
import { SubagentRegistryDoc, type SubagentRegistryState } from './subagentControl'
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
  limit?: number,
  queuedDraftFor?: (submissionId: number) => string | undefined
): Promise<OpenPiConversationView> {
  const watch = await conversation.watch(ctx, limit ? { min: limit } : undefined)
  let graphWatch: Awaited<ReturnType<Harness['watchTaskGraph']>> | undefined
  try {
    graphWatch = await harness.watchTaskGraph(ctx)
    const registry = await harness.snapshot(SubagentRegistryDoc, conversation.id, ctx)
    return projectConversationView({
      conversationView: watch.value,
      taskGraph: graphWatch.value,
      subagentRegistry: registry,
      meta,
      queuedTextFor,
      queuedDraftFor,
    })
  } finally {
    await Promise.all([
      graphWatch?.stop().catch(() => undefined),
      watch.stop().catch(() => undefined),
    ])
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
  queuedDraftFor?: (submissionId: number) => string | undefined
  listener: (patch: ConversationViewPatch) => void
  onWarn: (error: unknown) => void
  ctx: Context
  flushMs?: number
}): Promise<LiveViewSubscription> {
  const {
    harness,
    conversation,
    getMeta,
    queuedTextFor,
    queuedDraftFor,
    listener,
    onWarn,
    ctx,
    flushMs,
  } = params
  let convWatch: Awaited<ReturnType<Conversation['watch']>> | undefined
  let graphWatch: Awaited<ReturnType<Harness['watchTaskGraph']>> | undefined
  let registryWatch: DocumentWatch<SubagentRegistryState> | undefined
  try {
    const [convRes, graphRes, regRes] = await Promise.allSettled([
      conversation.watch(ctx),
      harness.watchTaskGraph(ctx),
      harness.watchDoc(SubagentRegistryDoc, conversation.id, ctx),
    ])
    if (convRes.status === 'fulfilled') convWatch = convRes.value
    if (graphRes.status === 'fulfilled') graphWatch = graphRes.value
    if (regRes.status === 'fulfilled') registryWatch = regRes.value
    if (convRes.status === 'rejected') throw convRes.reason
    if (graphRes.status === 'rejected') throw graphRes.reason
    if (regRes.status === 'rejected') throw regRes.reason
    if (!convWatch || !graphWatch) throw new Error('Failed to acquire durable conversation watches')

    let latestView: ConversationView = convWatch.value
    let latestGraph: TaskGraph = graphWatch.value
    let latestRegistry: SubagentRegistryState | undefined = registryWatch?.value

    const project = (): OpenPiConversationView =>
      projectConversationView({
        conversationView: latestView,
        taskGraph: latestGraph,
        subagentRegistry: latestRegistry,
        meta: getMeta(),
        queuedTextFor,
        queuedDraftFor,
      })

    const broadcaster: ConversationDeltaBroadcaster = createConversationDeltaBroadcaster(
      project(),
      { flushMs }
    )
    const removeListener = broadcaster.subscribe(listener)

    let stopped = false
    let acquiringRegistry = false

    const startRegistryWatch = (watch: DocumentWatch<SubagentRegistryState>): void => {
      watch.start(async (call) => {
        if (stopped || call.kind !== 'value') return
        try {
          latestRegistry = call.value
          broadcaster.update(project())
        } catch (err) {
          onWarn(err)
        }
      })
    }

    const ensureRegistryWatch = async (): Promise<void> => {
      if (stopped || registryWatch || acquiringRegistry) return
      acquiringRegistry = true
      try {
        // `watchDoc` is non-creating: lazily attach once `subagent_spawn` first creates the doc.
        const acquired = await harness.watchDoc(SubagentRegistryDoc, conversation.id, ctx)
        if (!acquired) return
        if (stopped) {
          await acquired.stop().catch(() => undefined)
          return
        }
        registryWatch = acquired
        latestRegistry = acquired.value
        startRegistryWatch(acquired)
        broadcaster.update(project())
      } catch (err) {
        onWarn(err)
      } finally {
        acquiringRegistry = false
      }
    }

    if (registryWatch) startRegistryWatch(registryWatch)

    convWatch.start(async (call) => {
      if (stopped || call.kind !== 'value') return
      try {
        latestView = call.value
        if (!registryWatch) void ensureRegistryWatch()
        broadcaster.update(project())
      } catch (err) {
        onWarn(err)
      }
    })
    graphWatch.start(async (call) => {
      if (stopped || call.kind !== 'value') return
      try {
        latestGraph = call.value
        if (!registryWatch && Object.keys(latestGraph.tasks).length > 0) {
          void ensureRegistryWatch()
        }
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
          convWatch?.stop().catch(() => undefined),
          graphWatch?.stop().catch(() => undefined),
          registryWatch?.stop().catch(() => undefined),
        ])
      },
    }
  } catch (err) {
    await Promise.all([
      convWatch?.stop().catch(() => undefined),
      graphWatch?.stop().catch(() => undefined),
      registryWatch?.stop().catch(() => undefined),
    ])
    throw err
  }
}
