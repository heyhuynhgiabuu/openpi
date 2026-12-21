import { z } from 'zod'
import { parseDurableConversationId } from '../conversationViewAdapter'
import type { ExtensionUiRequest } from '../extensionUiTypes'
import {
  conversationViewPatchSchema,
  sessionEventSchema,
  type ActivityEntry,
  type AgentReviewSummary,
  type ConversationViewPatch,
  type GitChangedFile,
  type GitStatusResult,
  type NotificationSnapshot,
  type SessionEvent,
  type SessionReady,
} from '../ipc'
import type { DaemonClient } from './daemonClient'
import { setActiveWebCwd } from './runtimeCapabilities'
import type { SseFrame, SseStatus } from './sseStream'
import { dispatchGlobalFrame } from './webOpenPiEvents'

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
          // Keep `undelivered` until a newer emit so every early subscriber receives SessionReady.
          if (listeners.has(listener) && undelivered === pending) listener(pending)
        })
      }
      return () => void listeners.delete(listener)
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
    /* storage unavailable */
  }
}

const sessionEventEnvelopeSchema = z.object({
  conversationId: z.number().int().positive(),
  event: z.unknown(),
})

export interface WebTabState {
  readonly client: DaemonClient
  activeConversationId: number | null
  activeSessionPath: string | null
  activeCwd: string | null
  activeRootCwd: string | null
  cwdGeneration: number
  reviewGeneration: number
  lastReviewSummary: AgentReviewSummary
  readonly sessionReady: ReplayChannel<SessionReady>
  readonly activeSessionChanged: Set<() => void>
  readonly sessionEvents: Set<(event: SessionEvent) => void>
  readonly viewPatches: Set<(patch: ConversationViewPatch) => void>
  readonly indexUpdated: Set<() => void>
  readonly activityUpdates: Set<(entry: ActivityEntry) => void>
  readonly notificationsUpdates: Set<(snapshot: NotificationSnapshot) => void>
  readonly permissionsChanged: Set<() => void>
  readonly extensionUiRequests: Set<(req: ExtensionUiRequest) => void>
  readonly fileTreeChanged: Set<() => void>
  readonly gitStatusChanged: Set<(status: GitStatusResult) => void>
  readonly agentChangedFiles: Set<(payload: { count: number; files: GitChangedFile[] }) => void>
  readonly agentReviewChanged: Set<(summary: AgentReviewSummary) => void>
  readonly conversationStreams: Map<number, () => void>
  readonly onDispose: Set<() => void>
  onActiveGitStatusEvent?: (status: GitStatusResult) => void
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
  const activeSessionChanged = new Set<() => void>()
  const sessionEvents = new Set<(event: SessionEvent) => void>()
  const viewPatches = new Set<(patch: ConversationViewPatch) => void>()
  const indexUpdated = new Set<() => void>()
  const activityUpdates = new Set<(entry: ActivityEntry) => void>()
  const notificationsUpdates = new Set<(snapshot: NotificationSnapshot) => void>()
  const permissionsChanged = new Set<() => void>()
  const extensionUiRequests = new Set<(req: ExtensionUiRequest) => void>()
  const pendingExtensionUi = new Map<string, ExtensionUiRequest>()
  const fileTreeChanged = new Set<() => void>()
  const gitStatusChanged = new Set<(status: GitStatusResult) => void>()
  const agentChangedFiles = new Set<(payload: { count: number; files: GitChangedFile[] }) => void>()
  const agentReviewChanged = new Set<(summary: AgentReviewSummary) => void>()
  const conversationStreams = new Map<number, () => void>()
  const onDispose = new Set<() => void>()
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
    cwdGeneration: 0,
    reviewGeneration: 0,
    lastReviewSummary: { changes: [] },
    sessionReady,
    activeSessionChanged,
    sessionEvents,
    viewPatches,
    indexUpdated,
    activityUpdates,
    notificationsUpdates,
    permissionsChanged,
    extensionUiRequests,
    fileTreeChanged,
    gitStatusChanged,
    agentChangedFiles,
    agentReviewChanged,
    conversationStreams,
    onDispose,

    setActiveSession(ready: SessionReady): void {
      if (disposed) return
      const cwdChanged = state.activeCwd !== ready.cwd
      state.activeConversationId = parseDurableConversationId(ready.sessionFile)
      state.activeSessionPath = ready.sessionFile ?? null
      state.activeCwd = ready.cwd
      state.activeRootCwd = ready.rootCwd ?? ready.cwd
      if (cwdChanged) state.cwdGeneration += 1
      state.reviewGeneration += 1
      state.lastReviewSummary = { changes: [] }
      setActiveWebCwd(ready.cwd)
      writeStoredActiveSession(state.activeSessionPath)
      sessionReady.emit(ready)
      for (const cb of [...activeSessionChanged]) cb()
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
      return () => void extensionUiRequests.delete(listener)
    },

    clearPendingExtensionUi: (id: string): void => void pendingExtensionUi.delete(id),

    handleGlobalFrame(frame: SseFrame): void {
      dispatchGlobalFrame(
        {
          activeCwd: state.activeCwd,
          activeSessionPath: state.activeSessionPath,
          indexUpdated,
          activityUpdates,
          notificationsUpdates,
          permissionsChanged,
          extensionUiRequests,
          pendingExtensionUi,
          fileTreeChanged,
          gitStatusChanged,
          agentChangedFiles,
          agentReviewChanged,
          emitSessionEvent,
          onActiveGitStatusEvent: (s) => state.onActiveGitStatusEvent?.(s),
          onActiveReviewEvent: (summary) => {
            state.reviewGeneration += 1
            state.lastReviewSummary = summary
          },
        },
        frame
      )
    },

    handleSseStatus(status: SseStatus): void {
      if (status === 'reconnecting' || status === 'closed') pendingExtensionUi.clear()
      onStreamStatus?.(status)
    },

    dispose(): void {
      disposed = true
      for (const cleanup of [...onDispose]) cleanup()
      onDispose.clear()
      state.cwdGeneration += 1
      state.reviewGeneration += 1
      state.lastReviewSummary = { changes: [] }
      setActiveWebCwd(null)
      for (const stop of [...conversationStreams.values()]) stop()
      conversationStreams.clear()
      sessionReady.clear()
      activeSessionChanged.clear()
      sessionEvents.clear()
      viewPatches.clear()
      indexUpdated.clear()
      activityUpdates.clear()
      notificationsUpdates.clear()
      permissionsChanged.clear()
      extensionUiRequests.clear()
      pendingExtensionUi.clear()
      fileTreeChanged.clear()
      gitStatusChanged.clear()
      agentChangedFiles.clear()
      agentReviewChanged.clear()
    },
  }
  return state
}
