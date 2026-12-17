import { ipcRenderer } from 'electron'
import type {
  BrowserAgentState,
  BrowserCaptureResult,
  BrowserConsoleErrorsResult,
  BrowserDevicePreset,
  BrowserNavigateResult,
  BrowserPickResult,
  BrowserPickStartResult,
  BrowserPickState,
  BrowserSetBounds,
  BrowserShortcut,
  BrowserState,
} from '../../src/lib/ipc'
import {
  browserAgentStateSchema,
  browserCaptureResultSchema,
  browserConsoleErrorsResultSchema,
  browserPickResultSchema,
  browserPickStateSchema,
  browserShortcutSchema,
  browserStateSchema,
  IPC,
} from '../../src/lib/ipc'

export const browserApi = {
  browserNavigate: (url: string): Promise<BrowserNavigateResult> =>
    ipcRenderer.invoke(IPC.BROWSER_NAVIGATE, { url }),

  browserHistory: (action: 'back' | 'forward' | 'reload' | 'stop'): Promise<void> =>
    ipcRenderer.invoke(IPC.BROWSER_HISTORY, { action }),

  browserSetBounds: (bounds: BrowserSetBounds): void => {
    ipcRenderer.send(IPC.BROWSER_SET_BOUNDS, bounds)
  },

  browserSetDevice: (preset: BrowserDevicePreset): Promise<void> =>
    ipcRenderer.invoke(IPC.BROWSER_SET_DEVICE, { preset }),

  browserSetMuted: (muted: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.BROWSER_SET_MUTED, { muted }),

  browserDevTools: (): Promise<BrowserNavigateResult> => ipcRenderer.invoke(IPC.BROWSER_DEVTOOLS),

  browserClose: (): Promise<void> => ipcRenderer.invoke(IPC.BROWSER_CLOSE),

  browserCapture: (): Promise<BrowserCaptureResult> =>
    ipcRenderer
      .invoke(IPC.BROWSER_CAPTURE)
      .then((raw: unknown) => browserCaptureResultSchema.parse(raw)),

  browserPickStart: (): Promise<BrowserPickStartResult> =>
    ipcRenderer.invoke(IPC.BROWSER_PICK_START),

  browserPickCancel: (): Promise<void> => ipcRenderer.invoke(IPC.BROWSER_PICK_CANCEL),

  onBrowserPickResult: (cb: (result: BrowserPickResult) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = browserPickResultSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.BROWSER_PICK_RESULT, handler)
    return () => {
      ipcRenderer.removeListener(IPC.BROWSER_PICK_RESULT, handler)
    }
  },

  onBrowserPickState: (cb: (state: BrowserPickState) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = browserPickStateSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.BROWSER_PICK_STATE, handler)
    return () => {
      ipcRenderer.removeListener(IPC.BROWSER_PICK_STATE, handler)
    }
  },

  onBrowserState: (cb: (state: BrowserState) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = browserStateSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.BROWSER_STATE, handler)
    return () => {
      ipcRenderer.removeListener(IPC.BROWSER_STATE, handler)
    }
  },

  browserAgentStop: (): Promise<void> => ipcRenderer.invoke(IPC.BROWSER_AGENT_STOP),

  browserConsoleErrors: (): Promise<BrowserConsoleErrorsResult> =>
    ipcRenderer
      .invoke(IPC.BROWSER_CONSOLE_ERRORS)
      .then((raw: unknown) => browserConsoleErrorsResultSchema.parse(raw)),

  browserAgentGetState: (): Promise<BrowserAgentState> =>
    ipcRenderer
      .invoke(IPC.BROWSER_AGENT_STATE_GET)
      .then((raw: unknown) => browserAgentStateSchema.parse(raw)),

  onBrowserAgentState: (cb: (state: BrowserAgentState) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = browserAgentStateSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.BROWSER_AGENT_STATE, handler)
    return () => {
      ipcRenderer.removeListener(IPC.BROWSER_AGENT_STATE, handler)
    }
  },

  onBrowserShortcut: (cb: (shortcut: BrowserShortcut) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = browserShortcutSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.BROWSER_SHORTCUT, handler)
    return () => {
      ipcRenderer.removeListener(IPC.BROWSER_SHORTCUT, handler)
    }
  },
} as const
