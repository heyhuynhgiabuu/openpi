import type { DaemonClient } from './daemonClient'
import type { SseFrame, SseStatus } from './sseStream'

export interface WebConvStreamManagerOptions {
  readonly client: DaemonClient
  readonly getActiveConversationId: () => number | null
  readonly isDisposed: () => boolean
  readonly onResync: () => void
  readonly onConversationFrame: (frame: SseFrame, convId: number | null) => boolean
  readonly onGlobalFrame: (frame: SseFrame) => void
  readonly onSseStatus: (status: SseStatus) => void
}

export interface WebConvStreamManager {
  startPrimary(): void
  openConversation(conversationId: number): void
  closeConversation(conversationId: number): void
  dispose(): void
}

/**
 * Keeps the primary multiplexed `/api/v1/events` stream for global updates plus one
 * held conversation, and uses secondary per-conversation streams only when additional
 * conversations (e.g. `SubagentInspectorTab`) are mounted concurrently.
 */
export function createWebConvStreamManager(
  options: WebConvStreamManagerOptions
): WebConvStreamManager {
  const { client } = options
  const secondaryStreams = new Map<number, { stop: () => void; gen: number }>()
  let stopPrimary: (() => void) | null = null
  let primaryConvId: number | null = null
  let primaryGen = 0
  let secondarySeq = 0
  let lastEventId: string | null = null
  let pendingReconnect = false

  const closeSecondary = (conversationId: number): void => {
    const existing = secondaryStreams.get(conversationId)
    if (!existing) return
    secondaryStreams.delete(conversationId)
    existing.stop()
  }

  const connectPrimary = (convId: number | null, forceRefresh: boolean): void => {
    if (options.isDisposed()) return
    if (!forceRefresh && stopPrimary && primaryConvId === convId) return
    const prev = stopPrimary
    stopPrimary = null
    primaryConvId = convId
    const gen = ++primaryGen
    prev?.()
    stopPrimary = client.openEventsStream({
      conversationId: convId,
      getLastEventId: () => lastEventId,
      onFrame: (frame) => {
        if (options.isDisposed() || gen !== primaryGen) return
        if (frame.id) lastEventId = frame.id
        if (frame.event === 'not_found' && convId !== null) {
          const next = secondaryStreams.keys().next().value
          if (next !== undefined) {
            closeSecondary(next)
            connectPrimary(next, true)
          } else {
            connectPrimary(null, false)
          }
          return
        }
        if (frame.event === 'resync') {
          lastEventId = frame.id ?? null
          options.onResync()
          return
        }
        if (options.onConversationFrame(frame, convId)) return
        options.onGlobalFrame(frame)
      },
      onStatus: (status) => {
        if (options.isDisposed() || gen !== primaryGen) return
        if (status === 'reconnecting') pendingReconnect = true
        else if (status === 'connected' && pendingReconnect) {
          pendingReconnect = false
          void client.openFileSession().catch(() => undefined)
        }
        options.onSseStatus(status)
      },
    })
  }

  const openSecondary = (conversationId: number): void => {
    closeSecondary(conversationId)
    const gen = ++secondarySeq
    const stop = client.openEventsStream({
      conversationId,
      scope: 'conv',
      onFrame: (frame) => {
        if (options.isDisposed() || secondaryStreams.get(conversationId)?.gen !== gen) return
        if (frame.event === 'not_found') {
          closeSecondary(conversationId)
          return
        }
        options.onConversationFrame(frame, conversationId)
      },
    })
    secondaryStreams.set(conversationId, { stop, gen })
  }

  return {
    startPrimary: () => {
      if (!options.isDisposed() && !stopPrimary) {
        connectPrimary(options.getActiveConversationId(), false)
      }
    },
    openConversation: (conversationId) => {
      if (options.isDisposed()) return
      if (!stopPrimary || primaryConvId === null || primaryConvId === conversationId) {
        closeSecondary(conversationId)
        connectPrimary(conversationId, true)
        return
      }
      openSecondary(conversationId)
    },
    closeConversation: (conversationId) => {
      if (options.isDisposed()) return
      if (secondaryStreams.has(conversationId)) {
        closeSecondary(conversationId)
        return
      }
      if (primaryConvId !== conversationId) return
      const next = secondaryStreams.keys().next().value
      if (next !== undefined) {
        closeSecondary(next)
        connectPrimary(next, true)
      } else {
        connectPrimary(null, false)
      }
    },
    dispose: () => {
      primaryGen += 1
      secondarySeq += 1
      stopPrimary?.()
      stopPrimary = null
      primaryConvId = null
      pendingReconnect = false
      for (const entry of [...secondaryStreams.values()]) entry.stop()
      secondaryStreams.clear()
    },
  }
}
