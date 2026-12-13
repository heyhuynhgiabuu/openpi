import { ipcRenderer } from 'electron'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import type {
  ArtifactUpdate,
  ConversationViewPatch,
  RemoteSessionUpdate,
  SessionError,
  SessionEvent,
  SessionReady,
} from '../../src/lib/ipc'
import {
  artifactUpdateSchema,
  conversationViewPatchSchema,
  IPC,
  sessionErrorSchema,
  sessionEventSchema,
  sessionReadySchema,
} from '../../src/lib/ipc'
import { createReplayChannel } from './sessionReadyReplay'

interface RemoteSessionStatusPayload {
  app: string
  status: string
  pid: number
  workspace?: string
  sessionFile?: string | null
}

// Registered at preload time so a SESSION_READY sent before the renderer subscribes is replayed.
const sessionReadyChannel = createReplayChannel<SessionReady>(
  (onRaw) => ipcRenderer.on(IPC.SESSION_READY, (_event, raw: unknown) => onRaw(raw)),
  (raw) => {
    const parsed = sessionReadySchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  }
)

// Artifact updates are sticky: the latest payload is replayed to every new listener
// (a preview opened after the watcher emitted must still see the current documents).
const artifactUpdateListeners = new Set<(payload: ArtifactUpdate) => void>()
let latestArtifactUpdate: ArtifactUpdate | null = null
ipcRenderer.on(IPC.ARTIFACT_UPDATE, (_event, raw: unknown) => {
  const parsed = artifactUpdateSchema.safeParse(raw)
  if (!parsed.success) return
  latestArtifactUpdate = parsed.data
  for (const listener of [...artifactUpdateListeners]) listener(parsed.data)
})

export const eventsApi = {
  sendPrompt: (text: string): Promise<void> => ipcRenderer.invoke(IPC.SEND_PROMPT, { text }),

  onSessionReady: (cb: (payload: SessionReady) => void) => sessionReadyChannel.subscribe(cb),

  onSessionEvent: (cb: (event: SessionEvent) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = sessionEventSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.SESSION_EVENT, handler)
    return () => ipcRenderer.removeListener(IPC.SESSION_EVENT, handler)
  },

  onConversationViewPatch: (cb: (patch: ConversationViewPatch) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = conversationViewPatchSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.CONVERSATION_VIEW_PATCH, handler)
    return () => ipcRenderer.removeListener(IPC.CONVERSATION_VIEW_PATCH, handler)
  },

  onSessionError: (cb: (error: SessionError) => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = sessionErrorSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.SESSION_ERROR, handler)
    return () => ipcRenderer.removeListener(IPC.SESSION_ERROR, handler)
  },

  onSessionIndexUpdated: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on(IPC.SESSION_INDEX_UPDATED, handler)
    return () => ipcRenderer.removeListener(IPC.SESSION_INDEX_UPDATED, handler)
  },

  onRemoteSessionStatus: (cb: (payload: RemoteSessionStatusPayload) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: RemoteSessionStatusPayload) =>
      cb(payload)
    ipcRenderer.on(IPC.REMOTE_SESSION_STATUS, handler)
    return () => ipcRenderer.removeListener(IPC.REMOTE_SESSION_STATUS, handler)
  },

  onRemoteSessionUpdate: (cb: (payload: RemoteSessionUpdate) => void) => {
    const handler = (_: Electron.IpcRendererEvent, payload: RemoteSessionUpdate) => cb(payload)
    ipcRenderer.on(IPC.REMOTE_SESSION_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC.REMOTE_SESSION_UPDATE, handler)
  },

  onArtifactUpdate: (cb: (payload: ArtifactUpdate) => void) => {
    artifactUpdateListeners.add(cb)
    const pending = latestArtifactUpdate
    if (pending !== null) {
      queueMicrotask(() => {
        if (artifactUpdateListeners.has(cb)) cb(pending)
      })
    }
    return () => {
      artifactUpdateListeners.delete(cb)
    }
  },

  onFileFindShortcut: (fn: () => void) => {
    const handler = () => fn()
    ipcRenderer.on(IPC.FILE_FIND_SHORTCUT, handler)
    return () => ipcRenderer.removeListener(IPC.FILE_FIND_SHORTCUT, handler)
  },

  onExtensionUiRequest: (cb: (request: ExtensionUiRequest) => void) => {
    const handler = (_: Electron.IpcRendererEvent, request: ExtensionUiRequest) => cb(request)
    ipcRenderer.on(IPC.EXTENSION_UI_REQUEST, handler)
    return () => ipcRenderer.removeListener(IPC.EXTENSION_UI_REQUEST, handler)
  },

  resolveExtensionUi: (response: ExtensionUiResponse): Promise<void> =>
    ipcRenderer.invoke(IPC.RESOLVE_EXTENSION_UI, response),
} as const
