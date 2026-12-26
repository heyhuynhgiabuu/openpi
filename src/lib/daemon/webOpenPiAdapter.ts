import type { OpenPiAPI } from '../ipc/api'
import { parseDurableConversationId } from '../conversationViewAdapter'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../extensionUiTypes'
import type {
  ActivityEntry,
  ConversationViewPatch,
  NotificationSnapshot,
  SessionEvent,
  SessionReady,
} from '../ipc'
import { DaemonRpcError, type DaemonClient } from './daemonClient'
import { applyRuntimeCapabilityPatch, setRuntimeCapabilities } from './runtimeCapabilities'
import type { SseStatus } from './sseStream'
import { attachReviewSeenBackend } from '../reviewSeenState'
import { createWebArtifactMethods } from './webCocaArtifacts'
import { createWebDevPreviewMethods } from './webOpenPiDevPreview'
import { createWebDeviceMethods } from './webOpenPiDevices'
import { createWebExportMethods } from './webOpenPiExport'
import { createWebFileMethods } from './webOpenPiFiles'
import { createWebGitMethods } from './webOpenPiGit'
import { createWebGondolinMethods } from './webOpenPiGondolin'
import { createWebParityMethods } from './webOpenPiParity'
import { createWebAttachmentMethods } from './webCocaAttachments'
import { createWebSearchMethods } from './webCocaSearch'
import { createWebPreviewMethods } from './webOpenPiPreview'
import { createWebPtyClient } from './webOpenPiPty'
import { createWebRemoteTargetMethods } from './webOpenPiRemoteTargets'
import { createWebResourceMethods } from './webOpenPiResources'
import { createWebSessionMethods } from './webOpenPiSession'
import {
  createWebTabState,
  readStoredActiveSession,
  writeStoredActiveSession,
} from './webOpenPiState'
import { createWebDesktopStubs } from './webOpenPiStubs'

const DEFAULT_FILE_SESSION_REFRESH_MS = 15 * 60_000
const MIN_FILE_SESSION_REFRESH_MS = 30_000

export interface WebOpenPiAdapterOptions {
  readonly client: DaemonClient
  readonly requestWorkspacePick: () => Promise<{ cancelled: boolean; path?: string }>
  readonly onStreamStatus?: (status: SseStatus) => void
}

export interface WebOpenPiAdapter {
  readonly api: OpenPiAPI
  start(): void
  bootstrap(): Promise<void>
  dispose(): void
}

function subscribeSet<T>(set: Set<T>, item: T): () => void {
  set.add(item)
  return () => {
    set.delete(item)
  }
}

export function createWebOpenPiAdapter(options: WebOpenPiAdapterOptions): WebOpenPiAdapter {
  let disposed = false
  let lastStreamStatus: SseStatus = 'closed'
  const refreshCapabilities = async (): Promise<void> => {
    const caps = await options.client.capabilities()
    if (disposed) return
    const deviceRole = caps.deviceRole ?? 'owner'
    applyRuntimeCapabilityPatch({
      controlEnabled: caps.controlEnabled,
      deviceRole,
      deviceExpiresAt: caps.deviceExpiresAt ?? null,
    })
  }
  const state = createWebTabState(options.client, (status) => {
    const reconnected = lastStreamStatus === 'reconnecting' && status === 'connected'
    lastStreamStatus = status
    if (reconnected && !disposed) {
      void refreshCapabilities().catch(() => undefined)
    }
    options.onStreamStatus?.(status)
  })
  const { openConversationById, ...sessionMethods } = createWebSessionMethods(
    state,
    options.requestWorkspacePick
  )
  const resourceMethods = createWebResourceMethods(state)
  const fileMethods = createWebFileMethods(state)
  const deviceMethods = createWebDeviceMethods(state)
  const exportMethods = createWebExportMethods(state)
  const gitMethods = createWebGitMethods(state)
  const parityMethods = createWebParityMethods(state)
  const attachmentMethods = createWebAttachmentMethods(state)
  const searchMethods = createWebSearchMethods(state)
  const previewMethods = createWebPreviewMethods(state)
  const devPreviewMethods = createWebDevPreviewMethods(options.client)
  const gondolinMethods = createWebGondolinMethods(options.client)
  const artifactMethods = createWebArtifactMethods(state)
  const remoteTargetMethods = createWebRemoteTargetMethods(state)
  const ptyClient = createWebPtyClient(options.client)
  state.onDispose.add(() => ptyClient.dispose())
  const stubs = createWebDesktopStubs()

  let fileSessionTimer: ReturnType<typeof setInterval> | null = null

  const refreshFileSession = async (): Promise<number | null> => {
    const ttlSeconds = await options.client.openFileSession()
    if (disposed) {
      void options.client.closeFileSession().catch(() => undefined)
      return null
    }
    return ttlSeconds
  }

  const api = {
    ...stubs,
    ...sessionMethods,
    ...resourceMethods,
    ...fileMethods,
    ...deviceMethods,
    ...exportMethods,
    ...gitMethods,
    ...parityMethods,
    ...attachmentMethods,
    ...searchMethods,
    ...previewMethods,
    ...devPreviewMethods,
    ...gondolinMethods,
    ...artifactMethods,
    ...remoteTargetMethods,
    pty: {
      create: ptyClient.create,
      attach: ptyClient.attach,
      list: ptyClient.list,
      detach: ptyClient.detach,
      write: ptyClient.write,
      resize: ptyClient.resize,
      close: ptyClient.close,
      onData: ptyClient.onData,
      onExit: ptyClient.onExit,
    },
    onSessionReady: (cb: (payload: SessionReady) => void) => state.sessionReady.subscribe(cb),
    onSessionEvent: (cb: (event: SessionEvent) => void) => subscribeSet(state.sessionEvents, cb),
    onConversationViewPatch: (cb: (patch: ConversationViewPatch) => void) =>
      subscribeSet(state.viewPatches, cb),
    onSessionIndexUpdated: (cb: () => void) => subscribeSet(state.indexUpdated, cb),
    onSessionActivityUpdate: (cb: (entry: ActivityEntry) => void) =>
      subscribeSet(state.activityUpdates, cb),
    onNotificationsUpdate: (cb: (snapshot: NotificationSnapshot) => void) =>
      subscribeSet(state.notificationsUpdates, cb),
    onPermissionsChanged: (cb: () => void) => subscribeSet(state.permissionsChanged, cb),
    onExtensionUiRequest: (cb: (request: ExtensionUiRequest) => void) =>
      state.subscribeExtensionUi(cb),
    resolveExtensionUi: async (response: ExtensionUiResponse): Promise<void> => {
      await options.client.rpc('gates.resolveExtensionUi', { ...response })
      state.clearPendingExtensionUi(response.id)
    },
  } satisfies OpenPiAPI

  const start = (): void => {
    if (disposed) return
    state.startEventsStream()
  }
  const detachReviewSeen = attachReviewSeenBackend(api.reviewSeen, (cb) =>
    subscribeSet(state.reviewSeenResync, cb)
  )

  return {
    api,
    start,
    async bootstrap(): Promise<void> {
      await refreshCapabilities()
      if (disposed) return
      setRuntimeCapabilities({
        isWebMode: true,
        browserAvailable: false,
        canRevealFile: false,
        canRunInlineShell: false,
        canPickNativeWorkspace: false,
        canManageRemoteHost: false,
        canUpdateApp: false,
        canPreviewHtml: true,
      })
      const ttlSeconds = await refreshFileSession()
      if (disposed || ttlSeconds === null) return
      const refreshMs = Math.max(
        MIN_FILE_SESSION_REFRESH_MS,
        Math.min(DEFAULT_FILE_SESSION_REFRESH_MS, Math.floor((ttlSeconds * 1000) / 2))
      )
      if (fileSessionTimer === null) {
        fileSessionTimer = setInterval(() => {
          if (disposed) return
          void refreshFileSession().catch(() => undefined)
        }, refreshMs)
      }
      start()
      const savedId = parseDurableConversationId(readStoredActiveSession())
      if (savedId !== null) {
        try {
          await openConversationById(savedId, true)
          return
        } catch (err) {
          if (disposed) return
          if (
            !(err instanceof DaemonRpcError) ||
            err.code === 'cf_access_invalid' ||
            (err.status !== 404 && err.status !== 403)
          ) {
            throw err
          }
        }
      }
      const sessions = await sessionMethods.getSessions({ limit: 50 })
      if (disposed) return
      const target = sessions[0]
      if (!target) {
        if (savedId !== null) writeStoredActiveSession(null)
        return
      }
      const conversationId = parseDurableConversationId(target.path)
      if (conversationId === null) return
      await openConversationById(conversationId)
    },
    dispose(): void {
      disposed = true
      detachReviewSeen()
      if (fileSessionTimer !== null) {
        clearInterval(fileSessionTimer)
        fileSessionTimer = null
      }
      state.dispose()
    },
  }
}
