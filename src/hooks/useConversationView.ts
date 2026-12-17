import { createEffect, createMemo, createSignal } from 'solid-js'
import { createConversationViewClient } from '../lib/conversationViewClient'
import { acquireConversationView, releaseConversationView } from '../lib/conversationViewSubs'
import { conversationViewToMessages, extractViewDerivedState } from '../lib/conversationViewAdapter'
import type {
  ModelInfo,
  OpenPiConversationEntry,
  OpenPiConversationModel,
  OpenPiConversationView,
  OpenPiOrchestratorView,
  OpenPiQueuedItem,
} from '../lib/ipc'
import type { Message } from '../types/session'

/**
 * Reactive SolidJS hook consuming `OpenPiConversationView` + `@earendil-works/chord/delta`
 * patches over Electron IPC for durable sessions (Slice 3.4).
 */

const DEFAULT_OLDER_LIMIT = 50

export function useConversationView(getConversationId: () => number | null) {
  const [view, setView] = createSignal<OpenPiConversationView | null>(null)
  const [olderEntries, setOlderEntries] = createSignal<OpenPiConversationEntry[]>([])
  const [olderCursor, setOlderCursor] = createSignal<{
    hasMore: boolean
    beforeEntryId: number | null
  } | null>(null)
  const [isLoadingOlder, setIsLoadingOlder] = createSignal(false)
  const [ephemeralMessages, setEphemeralMessages] = createSignal<Message[]>([])
  const [pendingOrchestrator, setPendingOrchestrator] = createSignal<OpenPiOrchestratorView | null>(
    null
  )
  let baseEpoch = 0
  let loadingOlderInFlight = false
  /** Bumped by every loadOlder call and every conversation switch; only the latest request may clear the in-flight flag. */
  let olderRequest = 0

  createEffect(
    () => getConversationId(),
    (conversationId) => {
      baseEpoch += 1
      olderRequest += 1
      loadingOlderInFlight = false
      setView(null)
      setOlderEntries([])
      setOlderCursor(null)
      setIsLoadingOlder(false)
      setEphemeralMessages([])
      setPendingOrchestrator(null)
      if (conversationId === null) return

      const client = createConversationViewClient()
      let active = true

      const stopPatch = window.openpi.onConversationViewPatch((patch) => {
        if (!active || patch.conversationId !== conversationId) return
        try {
          const prevView = view()
          const next = client.apply(patch)
          if (patch.isBase) {
            baseEpoch += 1
            setOlderEntries([])
            setOlderCursor(null)
          } else if (
            prevView &&
            (olderEntries().length > 0 ||
              olderCursor() !== null ||
              loadingOlderInFlight ||
              isLoadingOlder()) &&
            next.entries.length > 0
          ) {
            // Preserve entries evicted from the live sliding window so loaded history has no gap.
            const nextFirstId = next.entries[0].id
            const evicted = prevView.entries.filter((entry) => entry.id < nextFirstId)
            if (evicted.length > 0) {
              setOlderEntries((prev) => {
                const seen = new Set(prev.map((e) => e.id))
                const toAppend = evicted.filter((e) => !seen.has(e.id))
                return toAppend.length > 0 ? [...prev, ...toAppend] : prev
              })
            }
          }
          setView(next)
        } catch {
          client.reset()
          // Only re-subscribe on incremental sequence gaps; never loop on a failing base snapshot.
          if (!patch.isBase) {
            void window.openpi.subscribeConversationView(conversationId).catch(() => undefined)
          }
        }
      })

      acquireConversationView(conversationId)

      // Solid 2 `createEffect(compute, effect)` expects a returned cleanup function.
      return () => {
        active = false
        stopPatch()
        client.reset()
        releaseConversationView(conversationId)
      }
    }
  )

  const hasMoreBefore = createMemo<boolean>(() => {
    const cursor = olderCursor()
    if (cursor !== null) return cursor.hasMore
    return view()?.hasMoreBefore ?? false
  })

  const nextBeforeEntryId = createMemo<number | null>(() => {
    const cursor = olderCursor()
    if (cursor !== null) return cursor.beforeEntryId
    return view()?.beforeEntryId ?? null
  })

  const messages = createMemo(() => {
    const current = view()
    const base = current ? conversationViewToMessages(current, olderEntries()) : []
    const extra = ephemeralMessages()
    return extra.length > 0 ? [...base, ...extra] : base
  })

  const derived = createMemo(() => extractViewDerivedState(view()))

  const loadOlder = async (): Promise<void> => {
    const conversationId = getConversationId()
    const beforeId = nextBeforeEntryId()
    if (conversationId === null || beforeId === null || loadingOlderInFlight) return
    const requestEpoch = baseEpoch
    olderRequest += 1
    const request = olderRequest
    loadingOlderInFlight = true
    setIsLoadingOlder(true)
    try {
      const page = await window.openpi.loadOlderConversationEntries(
        conversationId,
        beforeId,
        DEFAULT_OLDER_LIMIT
      )
      if (getConversationId() !== conversationId || baseEpoch !== requestEpoch) return
      if (page.entries.length > 0) {
        setOlderEntries((prev) => {
          const seen = new Set(page.entries.map((e) => e.id))
          return [...page.entries, ...prev.filter((e) => !seen.has(e.id))]
        })
      }
      setOlderCursor({ hasMore: page.hasMoreBefore, beforeEntryId: page.beforeEntryId })
    } finally {
      // A request from a conversation switched away from must not clear the next one's flag.
      if (request === olderRequest) {
        loadingOlderInFlight = false
        setIsLoadingOlder(false)
      }
    }
  }

  return {
    view,
    messages,
    isStreaming: createMemo(() => derived().isStreaming),
    steeringQueue: createMemo(() => derived().steeringQueue),
    followUpQueue: createMemo(() => derived().followUpQueue),
    queuedItems: createMemo<OpenPiQueuedItem[]>(() => view()?.queue.items ?? []),
    sessionName: createMemo(() => derived().sessionName),
    subagents: createMemo(() => derived().subagents),
    orchestrator: createMemo<OpenPiOrchestratorView | null>(() => view()?.orchestrator ?? null),
    pendingOrchestrator,
    setPendingOrchestrator,
    viewModel: createMemo<OpenPiConversationModel | null>(() => view()?.model ?? null),
    viewThinkingLevel: createMemo<string | null>(() => view()?.thinkingLevel ?? null),
    hasMoreBefore,
    isLoadingOlder,
    loadOlder,
    appendEphemeralMessage: (message: Message) =>
      setEphemeralMessages((prev) => [...prev, message]),
  }
}

function resolveViewModelInfo(
  viewModel: OpenPiConversationModel | null,
  available: readonly ModelInfo[],
  fallback: ModelInfo | null
): ModelInfo | null {
  if (!viewModel) return fallback
  const matched = available.find(
    (m) => m.provider === viewModel.provider && m.id === viewModel.modelId
  )
  if (matched) return matched
  if (fallback && fallback.provider === viewModel.provider && fallback.id === viewModel.modelId) {
    return fallback
  }
  return {
    id: viewModel.modelId,
    name: viewModel.name ?? viewModel.modelId,
    provider: viewModel.provider,
    reasoning: viewModel.reasoning ?? false,
    contextWindow: viewModel.contextWindow ?? 0,
  }
}

export function selectActiveConversationSignals(
  getConversationId: () => number | null,
  view: ReturnType<typeof useConversationView>,
  legacy: {
    messages: () => Message[]
    isStreaming: () => boolean
    steeringQueue: () => string[]
    followUpQueue: () => string[]
    sessionName: () => string | null
    currentModel: () => ModelInfo | null
    thinkingLevel: () => string
    models: () => ModelInfo[]
    hasMoreBefore: () => boolean
    isLoadingOlder: () => boolean
    loadOlder: () => Promise<void>
  }
) {
  const isDurable = () => getConversationId() !== null
  return {
    messages: createMemo(() => (isDurable() ? view.messages() : legacy.messages())),
    isStreaming: createMemo(() => (isDurable() ? view.isStreaming() : legacy.isStreaming())),
    steeringQueue: createMemo(() => (isDurable() ? view.steeringQueue() : legacy.steeringQueue())),
    followUpQueue: createMemo(() => (isDurable() ? view.followUpQueue() : legacy.followUpQueue())),
    queuedItems: createMemo<OpenPiQueuedItem[]>(() => (isDurable() ? view.queuedItems() : [])),
    sessionName: createMemo(() =>
      isDurable() ? (view.sessionName() ?? legacy.sessionName()) : legacy.sessionName()
    ),
    subagents: createMemo(() => (isDurable() ? view.subagents() : [])),
    orchestrator: createMemo<OpenPiOrchestratorView | null>(() =>
      isDurable() ? view.orchestrator() : view.pendingOrchestrator()
    ),
    currentModel: createMemo<ModelInfo | null>(() =>
      isDurable()
        ? resolveViewModelInfo(view.viewModel(), legacy.models(), legacy.currentModel())
        : legacy.currentModel()
    ),
    thinkingLevel: createMemo<string>(() =>
      isDurable() ? (view.viewThinkingLevel() ?? legacy.thinkingLevel()) : legacy.thinkingLevel()
    ),
    hasMoreHistoryBefore: createMemo(() =>
      isDurable() ? view.hasMoreBefore() : legacy.hasMoreBefore()
    ),
    isLoadingOlderHistory: createMemo(() =>
      isDurable() ? view.isLoadingOlder() : legacy.isLoadingOlder()
    ),
    loadOlderSessionMessages: () => (isDurable() ? view.loadOlder() : legacy.loadOlder()),
  }
}
