import { parseDurableConversationId } from '../conversationViewAdapter'
import type { ExtensionUiRequest } from '../extensionUiTypes'
import {
  type ActivityEntry,
  type AgentReviewSummary,
  type ConversationViewPatch,
  type GitChangedFile,
  type GitStatusResult,
  type McpOAuthEvent,
  type NotificationSnapshot,
  type ProviderLoginEvent,
  type SessionEvent,
  type SessionReady,
  type SideQuestionEvent,
  sessionEventSchema,
} from '../ipc'
import type { DaemonClient } from './daemonClient'
import { setActiveWebCwd } from './runtimeCapabilities'
import type { SseFrame, SseStatus } from './sseStream'
import { dispatchConversationFrame, dispatchGlobalFrame } from './webOpenPiEvents'
import {
  ACTIVE_SESSION_STORAGE_KEY,
  createKeyedReplayChannel,
  createReplayChannel,
  readStoredActiveSession,
  writeStoredActiveSession,
  type KeyedReplayChannel,
  type ReplayChannel,
} from './webOpenPiHelpers'

export {
  ACTIVE_SESSION_STORAGE_KEY,
  readStoredActiveSession,
  writeStoredActiveSession,
  type ReplayChannel,
}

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
  readonly sideQuestionEvents: Set<(event: SideQuestionEvent) => void>
  readonly providerLoginEvents: Set<(event: ProviderLoginEvent) => void>
  readonly mcpOAuthEvents: KeyedReplayChannel<McpOAuthEvent>
  readonly onDispose: Set<() => void>
  onActiveGitStatusEvent?: (status: GitStatusResult) => void
  setActiveSession(ready: SessionReady): void
  startEventsStream(): void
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
  const sideQuestionEvents = new Set<(event: SideQuestionEvent) => void>()
  const providerLoginEvents = new Set<(event: ProviderLoginEvent) => void>()
  const mcpOAuthEvents = createKeyedReplayChannel<McpOAuthEvent>()
  const onDispose = new Set<() => void>()
  let stopEventsStream: (() => void) | null = null
  let streamConversationId: number | null = null
  let streamGeneration = 0
  let lastEventId: string | null = null
  let lastSseStatus: SseStatus = 'closed'
  let disposed = false

  const emitSessionEvent = (raw: unknown): void => {
    const parsed = sessionEventSchema.safeParse(raw)
    if (!parsed.success) return
    for (const cb of [...sessionEvents]) cb(parsed.data)
  }

  const reconnectMultiplexedStream = (convId: number | null): void => {
    if (disposed) return
    if (stopEventsStream && streamConversationId === convId) return
    const preserveReconnect = lastSseStatus === 'reconnecting'
    const prev = stopEventsStream
    stopEventsStream = null
    streamConversationId = convId
    const gen = ++streamGeneration
    prev?.()
    stopEventsStream = client.openEventsStream({
      conversationId: convId,
      getLastEventId: () => lastEventId,
      onFrame: (frame) => {
        if (disposed || gen !== streamGeneration) return
        if (frame.id) lastEventId = frame.id
        if (frame.event === 'not_found' && convId !== null) {
          reconnectMultiplexedStream(null)
          return
        }
        if (frame.event === 'resync') {
          lastEventId = frame.id ?? null
          for (const set of [indexUpdated, permissionsChanged, fileTreeChanged]) {
            for (const cb of [...set]) cb()
          }
          return
        }
        if (
          dispatchConversationFrame({
            frame,
            convId,
            activeConversationId: state.activeConversationId,
            viewPatches,
            emitSessionEvent,
          })
        ) {
          return
        }
        state.handleGlobalFrame(frame)
      },
      onStatus: (status) => {
        if (disposed || gen !== streamGeneration) return
        const reconnected =
          status === 'connected' && (lastSseStatus === 'reconnecting' || preserveReconnect)
        lastSseStatus = status
        if (reconnected) void client.openFileSession().catch(() => undefined)
        state.handleSseStatus(status)
      },
    })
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
    sideQuestionEvents,
    providerLoginEvents,
    mcpOAuthEvents,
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

    startEventsStream: () => {
      if (!disposed && !stopEventsStream) reconnectMultiplexedStream(state.activeConversationId)
    },
    openConversationStream: (conversationId) => {
      if (!disposed) reconnectMultiplexedStream(conversationId)
    },
    closeConversationStream: (conversationId) => {
      if (!disposed && streamConversationId === conversationId) reconnectMultiplexedStream(null)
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
          sideQuestionEvents,
          providerLoginEvents,
          mcpOAuthEvents,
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
      if (status === 'reconnecting' || status === 'closed') {
        pendingExtensionUi.clear()
        mcpOAuthEvents.clearPending()
      }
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
      streamGeneration += 1
      stopEventsStream?.()
      stopEventsStream = null
      streamConversationId = null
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
      sideQuestionEvents.clear()
      providerLoginEvents.clear()
      mcpOAuthEvents.clear()
    },
  }
  return state
}
