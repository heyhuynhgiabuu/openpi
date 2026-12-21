import { z } from 'zod'
import { parseDurableConversationId } from '../conversationViewAdapter'
import { extensionUiRequestSchema, type ExtensionUiRequest } from '../extensionUiTypes'
import {
  activityEntrySchema,
  conversationViewPatchSchema,
  notificationSnapshotSchema,
  sessionEventSchema,
  type ActivityEntry,
  type ConversationViewPatch,
  type NotificationSnapshot,
  type SessionEvent,
  type SessionReady,
} from '../ipc'
import type { DaemonClient } from './daemonClient'
import { daemonCapabilitiesSchema } from './daemonClient'
import { setRuntimeCapabilities } from './runtimeCapabilities'
import type { SseFrame, SseStatus } from './sseStream'

export const ACTIVE_SESSION_STORAGE_KEY = 'openpi:web:activeSession'

export interface ReplayChannel<T> {
  emit(payload: T): void
  subscribe(listener: (payload: T) => void): () => void
  clear(): void
}

function createReplayChannel<T>(): ReplayChannel<T> {
  const listeners = new Set<(payload: T) => void>()
  let undelivered: T | null = null
  return {
    emit(payload) {
      if (listeners.size === 0) {
        undelivered = payload
        return
      }
      undelivered = null
      for (const listener of [...listeners]) listener(payload)
    },
    subscribe(listener) {
      listeners.add(listener)
      const pending = undelivered
      if (pending !== null) {
        queueMicrotask(() => {
          // Match preload replay semantics: keep `undelivered` until a newer live emit arrives
          // so every subscriber that attaches before then receives the initial SessionReady.
          if (listeners.has(listener) && undelivered === pending) {
            listener(pending)
          }
        })
      }
      return () => {
        listeners.delete(listener)
      }
    },
    clear() {
      listeners.clear()
      undelivered = null
    },
  }
}

export function readStoredActiveSession(): string | null {
  try {
    return typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)
      : null
  } catch {
    return null
  }
}

export function writeStoredActiveSession(sessionPath: string | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    if (sessionPath) sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, sessionPath)
    else sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY)
  } catch {
    // Storage unavailable (private mode / quota).
  }
}

const sessionEventEnvelopeSchema = z.object({
  conversationId: z.number().int().positive(),
  event: z.unknown(),
})

const extensionUiDismissedSchema = z.object({
  id: z.string().min(1),
})

export interface WebTabState {
  readonly client: DaemonClient
  activeConversationId: number | null
  activeSessionPath: string | null
  activeCwd: string | null
  activeRootCwd: string | null
  readonly sessionReady: ReplayChannel<SessionReady>
  readonly sessionEvents: Set<(event: SessionEvent) => void>
  readonly viewPatches: Set<(patch: ConversationViewPatch) => void>
  readonly indexUpdated: Set<() => void>
  readonly activityUpdates: Set<(entry: ActivityEntry) => void>
  readonly notificationsUpdates: Set<(snapshot: NotificationSnapshot) => void>
  readonly permissionsChanged: Set<() => void>
  readonly extensionUiRequests: Set<(req: ExtensionUiRequest) => void>
  readonly conversationStreams: Map<number, () => void>
  setActiveSession(ready: SessionReady): void
  openConversationStream(conversationId: number): void
  closeConversationStream(conversationId: number): void
  subscribeExtensionUi(listener: (req: ExtensionUiRequest) => void): () => void
  clearPendingExtensionUi(id: string): void
  handleGlobalFrame(frame: SseFrame): void
  handleSseStatus(status: SseStatus): void
  dispose(): void
}

export function createWebTabState(
  client: DaemonClient,
  onStreamStatus?: (status: SseStatus) => void
): WebTabState {
  const sessionReady = createReplayChannel<SessionReady>()
  const sessionEvents = new Set<(event: SessionEvent) => void>()
  const viewPatches = new Set<(patch: ConversationViewPatch) => void>()
  const indexUpdated = new Set<() => void>()
  const activityUpdates = new Set<(entry: ActivityEntry) => void>()
  const notificationsUpdates = new Set<(snapshot: NotificationSnapshot) => void>()
  const permissionsChanged = new Set<() => void>()
  const extensionUiRequests = new Set<(req: ExtensionUiRequest) => void>()
  const pendingExtensionUi = new Map<string, ExtensionUiRequest>()
  const conversationStreams = new Map<number, () => void>()
  let disposed = false

  const emitSessionEvent = (raw: unknown): void => {
    const parsed = sessionEventSchema.safeParse(raw)
    if (!parsed.success) return
    for (const cb of [...sessionEvents]) cb(parsed.data)
  }

  const state: WebTabState = {
    client,
    activeConversationId: null,
    activeSessionPath: null,
    activeCwd: null,
    activeRootCwd: null,
    sessionReady,
    sessionEvents,
    viewPatches,
    indexUpdated,
    activityUpdates,
    notificationsUpdates,
    permissionsChanged,
    extensionUiRequests,
    conversationStreams,

    setActiveSession(ready: SessionReady): void {
      if (disposed) return
      state.activeConversationId = parseDurableConversationId(ready.sessionFile)
      state.activeSessionPath = ready.sessionFile ?? null
      state.activeCwd = ready.cwd
      state.activeRootCwd = ready.rootCwd ?? ready.cwd
      writeStoredActiveSession(state.activeSessionPath)
      sessionReady.emit(ready)
    },

    openConversationStream(conversationId: number): void {
      if (disposed) return
      state.closeConversationStream(conversationId)
      const stop = client.openConversationEvents(conversationId, {
        onFrame: (frame) => {
          if (frame.event === 'view_patch') {
            const parsed = conversationViewPatchSchema.safeParse(frame.data)
            if (!parsed.success) return
            for (const cb of [...viewPatches]) cb(parsed.data)
            return
          }
          if (frame.event === 'session_event') {
            const env = sessionEventEnvelopeSchema.safeParse(frame.data)
            if (!env.success || env.data.conversationId !== conversationId) return
            const eventObj = env.data.event
            const isPromptEnd =
              typeof eventObj === 'object' &&
              eventObj !== null &&
              'type' in eventObj &&
              eventObj.type === 'ui_prompt_end'
            if (isPromptEnd || conversationId === state.activeConversationId) {
              emitSessionEvent(eventObj)
            }
          }
        },
      })
      conversationStreams.set(conversationId, stop)
    },

    closeConversationStream(conversationId: number): void {
      const prev = conversationStreams.get(conversationId)
      if (!prev) return
      conversationStreams.delete(conversationId)
      prev()
    },

    subscribeExtensionUi(listener: (req: ExtensionUiRequest) => void): () => void {
      extensionUiRequests.add(listener)
      // Replay approvals that arrived on the global stream before `App` mounted.
      const snapshot = [...pendingExtensionUi.values()]
      if (snapshot.length > 0) {
        queueMicrotask(() => {
          if (disposed || !extensionUiRequests.has(listener)) return
          for (const req of snapshot) {
            if (pendingExtensionUi.get(req.id) === req) listener(req)
          }
        })
      }
      return () => {
        extensionUiRequests.delete(listener)
      }
    },

    clearPendingExtensionUi(id: string): void {
      pendingExtensionUi.delete(id)
    },

    handleGlobalFrame(frame: SseFrame): void {
      switch (frame.event) {
        case 'control_update': {
          const parsed = daemonCapabilitiesSchema.safeParse(frame.data)
          if (parsed.success) {
            setRuntimeCapabilities({ controlEnabled: parsed.data.controlEnabled })
          }
          return
        }
        case 'session_index_updated':
          for (const cb of [...indexUpdated]) cb()
          return
        case 'activity_update': {
          const parsed = activityEntrySchema.safeParse(frame.data)
          if (parsed.success) {
            for (const cb of [...activityUpdates]) cb(parsed.data)
          }
          return
        }
        case 'notifications_update': {
          const parsed = notificationSnapshotSchema.safeParse(frame.data)
          if (parsed.success) {
            for (const cb of [...notificationsUpdates]) cb(parsed.data)
          }
          return
        }
        case 'permissions_changed':
          for (const cb of [...permissionsChanged]) cb()
          return
        case 'extension_ui_request': {
          const parsed = extensionUiRequestSchema.safeParse(frame.data)
          if (parsed.success) {
            pendingExtensionUi.set(parsed.data.id, parsed.data)
            for (const cb of [...extensionUiRequests]) cb(parsed.data)
          }
          return
        }
        case 'extension_ui_dismissed': {
          const parsed = extensionUiDismissedSchema.safeParse(frame.data)
          if (parsed.success) {
            pendingExtensionUi.delete(parsed.data.id)
            emitSessionEvent({
              type: 'ui_prompt_end',
              id: parsed.data.id,
              kind: 'gate',
              title: '',
            })
          }
          return
        }
        default:
          return
      }
    },

    handleSseStatus(status: SseStatus): void {
      if (status === 'reconnecting' || status === 'closed') pendingExtensionUi.clear()
      onStreamStatus?.(status)
    },

    dispose(): void {
      disposed = true
      for (const stop of [...conversationStreams.values()]) stop()
      conversationStreams.clear()
      sessionReady.clear()
      sessionEvents.clear()
      viewPatches.clear()
      indexUpdated.clear()
      activityUpdates.clear()
      notificationsUpdates.clear()
      permissionsChanged.clear()
      extensionUiRequests.clear()
      pendingExtensionUi.clear()
    },
  }
  return state
}
