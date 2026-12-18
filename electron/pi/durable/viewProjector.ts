import {
  diffRevisions,
  encoder,
  isBase,
  type Encoder,
  type JsonValue,
} from '@earendil-works/chord/delta'
import type { Models } from '@earendil-works/pi-ai'
import type { ConversationView, TaskGraph } from '@earendil-works/pi-durable'
import {
  openPiConversationViewSchema,
  type ConversationViewPatch,
  type OpenPiConversationEntry,
  type OpenPiConversationModel,
  type OpenPiConversationView,
} from '../../../src/lib/ipc/conversationView'
import type { OrchestratorState } from './orchestratorDoc'
import { projectEntryRecord } from './viewEntryProjection'
import type { BackgroundSubagentEntry, SubagentRegistryState } from './subagentControl'
import { projectInboxQueue, projectLiveDoc, projectSubagents } from './viewLiveProjection'
import { projectLiveAgentModel, projectOrchestratorView } from './viewOrchestratorProjection'

/**
 * Main-process structural projector from pi-durable `ConversationView` + `TaskGraph` into
 * OpenPi's Zod-validated `OpenPiConversationView`, with `@earendil-works/chord/delta`
 * batched wire broadcasting for both Desktop IPC and Phase 9 PWA SSE.
 *
 * Zero `electron` or legacy SDK imports.
 */

export interface ConversationViewMeta {
  sessionId: string
  sessionName: string | null
  cwd: string
  model: OpenPiConversationModel | null
  thinkingLevel: string | null
}

export interface ProjectConversationViewInput {
  conversationView: ConversationView
  taskGraph?: TaskGraph
  subagentRegistry?: SubagentRegistryState | Readonly<Record<string, BackgroundSubagentEntry>>
  orchestratorState?: OrchestratorState
  models?: Models
  meta: ConversationViewMeta
  queuedTextFor?: (submissionId: number) => string | undefined
  queuedDraftFor?: (submissionId: number) => string | undefined
}

export function projectConversationView(
  input: ProjectConversationViewInput
): OpenPiConversationView {
  const {
    conversationView,
    taskGraph,
    subagentRegistry,
    orchestratorState,
    models,
    meta,
    queuedTextFor,
    queuedDraftFor,
  } = input
  const conversationId = Number(conversationView.conversation.id)

  const entries: OpenPiConversationEntry[] = []
  for (const record of conversationView.entries) {
    const projected = projectEntryRecord(record)
    if (projected) entries.push(projected)
  }

  const { live, hasActiveRun, hasActiveCompaction } = projectLiveDoc(conversationView.docs)
  const queue = projectInboxQueue(conversationView.docs, queuedTextFor, queuedDraftFor)
  const subagents = projectSubagents(conversationId, taskGraph, subagentRegistry, entries)

  let status: OpenPiConversationView['status'] = 'idle'
  if (hasActiveCompaction) status = 'compacting'
  else if (hasActiveRun) status = 'running'
  else if (live.runFailure) status = 'error'

  // `conversationView.before` in pi-durable is the newest unreturned older entry (inclusive).
  // Expose an exclusive cursor (`id < beforeEntryId`) so `loadOlderEntries(beforeEntryId)`
  // querying `maxEntryId: beforeEntryId - 1` never skips the boundary entry.
  const firstEntry = entries[0]
  const beforeEntryId =
    conversationView.before !== undefined
      ? firstEntry !== undefined
        ? firstEntry.id
        : Number(conversationView.before) + 1
      : null

  const liveAgent = projectLiveAgentModel(
    conversationView.docs,
    { model: meta.model, thinkingLevel: meta.thinkingLevel },
    models
  )
  const orchestrator = projectOrchestratorView(orchestratorState, models)

  const rawView: Record<string, unknown> = {
    conversationId,
    sessionId: meta.sessionId,
    sessionName: meta.sessionName,
    cwd: meta.cwd,
    status,
    model: liveAgent.model,
    thinkingLevel: liveAgent.thinkingLevel,
    entries,
    hasMoreBefore: beforeEntryId !== null,
    beforeEntryId,
    live,
    queue,
    subagents,
  }
  if (orchestrator) rawView.orchestrator = orchestrator

  return openPiConversationViewSchema.parse(rawView)
}

export interface DeltaBroadcasterOptions {
  /** Micro-batch coalescing window in ms (default 16ms; pass 0 for immediate synchronous flush). */
  flushMs?: number
}

export interface ConversationDeltaBroadcaster {
  readonly current: OpenPiConversationView
  readonly seq: number
  /** Subscribe a consumer; immediately emits an `isBase: true` snapshot with a fresh encoder. */
  subscribe(listener: (patch: ConversationViewPatch) => void): () => void
  /** Queue a new view revision; computes minimal `chord/delta` ops on flush. */
  update(next: OpenPiConversationView): void
  /** Flush any pending coalesced update immediately. */
  flush(): void
  /** Cancel pending timers and remove all subscribers. */
  close(): void
}

interface Subscriber {
  listener: (patch: ConversationViewPatch) => void
  wireEncoder: Encoder
}

/**
 * Broadcasts `OpenPiConversationView` revisions as `@earendil-works/chord/delta` wire patches.
 * Each subscriber owns its own `Encoder` so path-interning dictionaries never drift for late
 * joiners or reconnecting PWA clients.
 */
export function createConversationDeltaBroadcaster(
  initial: OpenPiConversationView,
  options: DeltaBroadcasterOptions = {}
): ConversationDeltaBroadcaster {
  const flushMs = options.flushMs ?? 16
  let published: OpenPiConversationView = initial
  let pending: OpenPiConversationView | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let seq = 0
  let closed = false
  let emitting = false
  const subscribers = new Set<Subscriber>()

  const emitNow = (next: OpenPiConversationView): void => {
    if (emitting) {
      pending = next
      return
    }
    emitting = true
    try {
      let target: OpenPiConversationView | null = next
      while (!closed && target !== null) {
        // SAFETY: `OpenPiConversationView` is strictly JSON-serializable (validated by Zod at boundary).
        const ops = diffRevisions(published as unknown as JsonValue, target as unknown as JsonValue)
        if (ops.length > 0) {
          const baseFrame = isBase(ops)
          published = target
          seq += 1
          const batchSeq = seq
          const batchConvId = published.conversationId
          for (const sub of [...subscribers]) {
            if (!subscribers.has(sub)) continue
            try {
              sub.listener({
                conversationId: batchConvId,
                seq: batchSeq,
                isBase: baseFrame,
                ops: sub.wireEncoder.encode(ops),
              })
            } catch {
              // Isolate subscriber delivery failures so other consumers stay in sync.
            }
          }
        }
        target = pending
        pending = null
      }
    } finally {
      emitting = false
    }
  }

  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (closed || pending === null) return
    const next = pending
    pending = null
    emitNow(next)
  }

  return {
    get current(): OpenPiConversationView {
      return pending ?? published
    },
    get seq(): number {
      return seq
    },

    subscribe(listener: (patch: ConversationViewPatch) => void): () => void {
      if (closed) return () => undefined
      // Flush any coalesced state so the new subscriber starts from the latest revision.
      if (pending !== null) flush()
      if (closed) return () => undefined
      const wireEncoder = encoder()
      const sub: Subscriber = { listener, wireEncoder }
      subscribers.add(sub)
      // SAFETY: `published` is strictly JSON-serializable (Zod-validated OpenPiConversationView).
      const baseOps = wireEncoder.encode([['r', published as unknown as JsonValue]])
      try {
        listener({
          conversationId: published.conversationId,
          seq,
          isBase: true,
          ops: baseOps,
        })
      } catch (error) {
        subscribers.delete(sub)
        throw error
      }
      return () => {
        subscribers.delete(sub)
      }
    },

    update(next: OpenPiConversationView): void {
      if (closed) return
      if (flushMs <= 0) {
        pending = null
        emitNow(next)
        return
      }
      pending = next
      if (timer === null) {
        timer = setTimeout(flush, flushMs)
      }
    },

    flush,

    close(): void {
      closed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
      subscribers.clear()
    },
  }
}
