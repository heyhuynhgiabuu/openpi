import { ipcRenderer } from 'electron'
import type {
  BrowserDevicePreset,
  BrowserNavigateResult,
  BrowserSetBounds,
  BrowserShortcut,
  BrowserState,
} from '../../src/lib/ipc'
import { browserShortcutSchema, browserStateSchema, IPC } from '../../src/lib/ipc'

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

  browserDevTools: (): Promise<void> => ipcRenderer.invoke(IPC.BROWSER_DEVTOOLS),

  browserClose: (): Promise<void> => ipcRenderer.invoke(IPC.BROWSER_CLOSE),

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
