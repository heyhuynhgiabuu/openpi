import type { ExtensionUiRequest } from '../../src/lib/extensionUiTypes'
import type { ConversationViewPatch } from '../../src/lib/ipc/conversationView'

/** P0 global event subset (kept minimal for existing `pwa/` desktop monitoring parity). */
export const REMOTE_EVENT_TYPES = new Set<string>([
  'agent_start',
  'agent_end',
  'message_start',
  'message_update',
  'message_end',
  'tool_execution_start',
  'tool_execution_update',
  'tool_execution_end',
  'queue_update',
])

/** Full event subset streamed to pinned per-conversation clients (`src/` Web UI & attach mode). */
export const PINNED_EVENT_TYPES = new Set<string>([
  'turn_start',
  'turn_end',
  'agent_start',
  'agent_end',
  'message_start',
  'message_update',
  'message_end',
  'tool_execution_start',
  'tool_execution_update',
  'tool_execution_end',
  'queue_update',
  'ui_prompt_start',
  'ui_prompt_end',
  'extension_error',
])

export type RemoteConversationEventSubscriber = (
  conversationId: number,
  listener: (event: Record<string, unknown>) => void
) => Promise<(() => Promise<void>) | null>

export interface SseHubExtraOptions {
  readonly subscribeConversationEvents?: RemoteConversationEventSubscriber
  readonly getPendingExtensionUiRequests?: () => readonly ExtensionUiRequest[]
  readonly getPendingDeviceEvents?: (
    deviceId: number
  ) => ReadonlyArray<{ type: string; data: unknown }>
}

export function formatSseFrame(type: string, data: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
}

export function replayInitialGlobalFrames(options: {
  deviceId: number
  extra?: SseHubExtraOptions
  isAlive: () => boolean
  writeFrame: (frame: string) => void
}): void {
  for (const req of options.extra?.getPendingExtensionUiRequests?.() ?? []) {
    options.writeFrame(formatSseFrame('extension_ui_request', req))
    if (!options.isAlive()) return
  }
  for (const pending of options.extra?.getPendingDeviceEvents?.(options.deviceId) ?? []) {
    options.writeFrame(formatSseFrame(pending.type, pending.data))
    if (!options.isAlive()) return
  }
}

export interface AttachedStreamClient {
  viewGeneration: number
  conversationId: number | null
  stopView: (() => Promise<void>) | null
  stopEvents: (() => Promise<void>) | null
}

export function startClientStreams(options: {
  client: AttachedStreamClient
  isAlive: () => boolean
  writeFrame: (frame: string) => void
  subscribeView?: (
    listener: (patch: ConversationViewPatch) => void
  ) => Promise<(() => Promise<void>) | null>
  subscribeConversationView?: (
    conversationId: number,
    listener: (patch: ConversationViewPatch) => void
  ) => Promise<(() => Promise<void>) | null>
  subscribeConversationEvents?: RemoteConversationEventSubscriber
}): void {
  const { client, isAlive, writeFrame } = options
  const gen = ++client.viewGeneration
  const prevStop = client.stopView
  client.stopView = null
  if (prevStop) void prevStop().catch(() => undefined)
  const prevEvents = client.stopEvents
  client.stopEvents = null
  if (prevEvents) void prevEvents().catch(() => undefined)

  const listener = (patch: ConversationViewPatch) => {
    if (isAlive() && client.viewGeneration === gen) {
      writeFrame(formatSseFrame('view_patch', patch))
    }
  }
  const targetId = client.conversationId
  const subscribe =
    targetId !== null
      ? options.subscribeConversationView
        ? () => options.subscribeConversationView?.(targetId, listener) ?? Promise.resolve(null)
        : null
      : options.subscribeView
        ? () => options.subscribeView?.(listener) ?? Promise.resolve(null)
        : null
  if (!subscribe) {
    if (isAlive()) writeFrame(formatSseFrame('view_reset', {}))
  } else {
    void subscribe()
      .then((stop) => {
        if (!stop) {
          if (isAlive() && client.viewGeneration === gen) {
            writeFrame(formatSseFrame('view_reset', {}))
          }
          return
        }
        if (!isAlive() || client.viewGeneration !== gen) {
          void stop().catch(() => undefined)
          return
        }
        client.stopView = stop
      })
      .catch(() => undefined)
  }

  if (targetId !== null && options.subscribeConversationEvents) {
    void options
      .subscribeConversationEvents(targetId, (event) => {
        if (!isAlive() || client.viewGeneration !== gen) return
        const type = typeof event.type === 'string' ? event.type : ''
        if (!PINNED_EVENT_TYPES.has(type)) return
        writeFrame(formatSseFrame('session_event', { conversationId: targetId, event }))
      })
      .then((stop) => {
        if (!stop) return
        if (!isAlive() || client.viewGeneration !== gen) {
          void stop().catch(() => undefined)
          return
        }
        client.stopEvents = stop
      })
      .catch(() => undefined)
  }
}
