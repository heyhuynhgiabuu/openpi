import type { Context } from '@earendil-works/chord/context'
import type { Models } from '@earendil-works/pi-ai'
import type {
  Conversation,
  ConversationView,
  DocumentWatch,
  Harness,
  JsonObject,
  TaskGraph,
} from '@earendil-works/pi-durable'
import type {
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  OpenPiConversationEntry,
  OpenPiConversationView,
} from '../../../src/lib/ipc'
import { entryIdOf } from './ids'
import { OrchestratorDoc, type OrchestratorState } from './orchestratorDoc'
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
  queuedDraftFor?: (submissionId: number) => string | undefined,
  models?: Models
): Promise<OpenPiConversationView> {
  const watch = await conversation.watch(ctx, limit ? { min: limit } : undefined)
  let graphWatch: Awaited<ReturnType<Harness['watchTaskGraph']>> | undefined
  try {
    graphWatch = await harness.watchTaskGraph(ctx)
    const [registry, orchestratorState] = await Promise.all([
      harness.snapshot(SubagentRegistryDoc, conversation.id, ctx),
      harness.snapshot(OrchestratorDoc, conversation.id, ctx),
    ])
    return projectConversationView({
      conversationView: watch.value,
      taskGraph: graphWatch.value,
      subagentRegistry: registry,
      orchestratorState,
      models,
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
  refreshOrchestrator(): void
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
  models?: Models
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
    models,
  } = params
  let convWatch: Awaited<ReturnType<Conversation['watch']>> | undefined
  let graphWatch: Awaited<ReturnType<Harness['watchTaskGraph']>> | undefined
  let registryWatch: DocumentWatch<SubagentRegistryState> | undefined
  let orchWatch: DocumentWatch<OrchestratorState> | undefined
  try {
    const [convRes, graphRes, regRes, orchRes] = await Promise.allSettled([
      conversation.watch(ctx),
      harness.watchTaskGraph(ctx),
      harness.watchDoc(SubagentRegistryDoc, conversation.id, ctx),
      harness.watchDoc(OrchestratorDoc, conversation.id, ctx),
    ])
    if (convRes.status === 'fulfilled') convWatch = convRes.value
    if (graphRes.status === 'fulfilled') graphWatch = graphRes.value
    if (regRes.status === 'fulfilled') registryWatch = regRes.value
    if (orchRes.status === 'fulfilled') orchWatch = orchRes.value
    if (convRes.status === 'rejected') throw convRes.reason
    if (graphRes.status === 'rejected') throw graphRes.reason
    if (regRes.status === 'rejected') throw regRes.reason
    if (orchRes.status === 'rejected') throw orchRes.reason
    if (!convWatch || !graphWatch) throw new Error('Failed to acquire durable conversation watches')

    let latestView: ConversationView = convWatch.value
    let latestGraph: TaskGraph = graphWatch.value
    let latestRegistry: SubagentRegistryState | undefined = registryWatch?.value
    let latestOrch: OrchestratorState | undefined = orchWatch?.value

    const project = (): OpenPiConversationView =>
      projectConversationView({
        conversationView: latestView,
        taskGraph: latestGraph,
        subagentRegistry: latestRegistry,
        orchestratorState: latestOrch,
        models,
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

    const startDocWatch = <T extends JsonObject>(
      watch: DocumentWatch<T>,
      assign: (value: T) => void
    ): void => {
      watch.start(async (call) => {
        if (stopped || call.kind !== 'value') return
        try {
          assign(call.value)
          broadcaster.update(project())
        } catch (err) {
          onWarn(err)
        }
      })
    }

    const createLazyDocWatch = <T extends JsonObject>(
      acquire: () => Promise<DocumentWatch<T> | undefined>,
      initial: DocumentWatch<T> | undefined,
      assign: (value: T) => void
    ) => {
      let current = initial
      let acquiring = false
      let retry = false
      if (current) startDocWatch(current, assign)
      return {
        isAttached: () => current !== undefined,
        ensure: async (): Promise<void> => {
          if (stopped || current) return
          if (acquiring) {
            retry = true
            return
          }
          acquiring = true
          try {
            do {
              retry = false
              const acquired = await acquire()
              if (!acquired) continue
              if (stopped) {
                await acquired.stop().catch(() => undefined)
                return
              }
              current = acquired
              assign(acquired.value)
              startDocWatch(acquired, assign)
              broadcaster.update(project())
              return
            } while (retry && !stopped && !current)
          } catch (err) {
            onWarn(err)
          } finally {
            acquiring = false
          }
        },
        stop: () => current?.stop().catch(() => undefined),
      }
    }

    const registryLazy = createLazyDocWatch(
      () => harness.watchDoc(SubagentRegistryDoc, conversation.id, ctx),
      registryWatch,
      (v) => (latestRegistry = v)
    )
    const orchLazy = createLazyDocWatch(
      () => harness.watchDoc(OrchestratorDoc, conversation.id, ctx),
      orchWatch,
      (v) => (latestOrch = v)
    )

    convWatch.start(async (call) => {
      if (stopped || call.kind !== 'value') return
      try {
        latestView = call.value
        if (!registryLazy.isAttached()) void registryLazy.ensure()
        if (!orchLazy.isAttached()) void orchLazy.ensure()
        broadcaster.update(project())
      } catch (err) {
        onWarn(err)
      }
    })
    graphWatch.start(async (call) => {
      if (stopped || call.kind !== 'value') return
      try {
        latestGraph = call.value
        if (!registryLazy.isAttached() && Object.keys(latestGraph.tasks).length > 0) {
          void registryLazy.ensure()
        }
        broadcaster.update(project())
      } catch (err) {
        onWarn(err)
      }
    })

    return {
      refreshOrchestrator(): void {
        if (!stopped && !orchLazy.isAttached()) void orchLazy.ensure()
      },
      async unsubscribe(): Promise<void> {
        if (stopped) return
        stopped = true
        removeListener()
        broadcaster.close()
        await Promise.all([
          convWatch?.stop().catch(() => undefined),
          graphWatch?.stop().catch(() => undefined),
          registryLazy.stop(),
          orchLazy.stop(),
        ])
      },
    }
  } catch (err) {
    await Promise.all([
      convWatch?.stop().catch(() => undefined),
      graphWatch?.stop().catch(() => undefined),
      registryWatch?.stop().catch(() => undefined),
      orchWatch?.stop().catch(() => undefined),
    ])
    throw err
  }
}
