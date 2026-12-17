/**
 * browser.ts — IPC handlers for the in-app Browser tab. Registered through
 * createAuthorizedIpcMain like every other privileged handler. The view
 * controller is injectable so tests can exercise handlers without Electron.
 */
import type { BrowserWindow, IpcMain } from 'electron'
import type { BrowserNavigateResult, BrowserSetBounds, BrowserSetDevice } from '../../src/lib/ipc'
import {
  browserAgentStateSchema,
  browserCaptureResultSchema,
  browserConsoleErrorsResultSchema,
  browserHistoryRequestSchema,
  browserPickStartResultSchema,
  browserNavigateRequestSchema,
  browserNavigateResultSchema,
  browserSetBoundsSchema,
  browserSetDeviceSchema,
  browserSetMutedSchema,
  IPC,
} from '../../src/lib/ipc'
import type { BrowserAgentBridge } from '../services/browser/browserAgentBridge'
import {
  createBrowserAgentBridge,
  initBrowserAgentBridge,
} from '../services/browser/browserAgentBridge'
import { captureBrowserPage, type CapturableWebContents } from '../services/browser/capturePage'
import { setBrowserAgentNavGuard } from '../services/browser/browserSession'
import type { BrowserViewController } from '../services/browser/browserView'
import { createBrowserViewController } from '../services/browser/browserView'

interface BrowserIpcDeps {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  getController?: () => BrowserViewController | null
  createController?: (win: BrowserWindow) => BrowserViewController
  agentBridge?: BrowserAgentBridge
  getCapturableWebContents?: () => CapturableWebContents | null
}

export function registerBrowserIpc(deps: BrowserIpcDeps): void {
  let bound: { win: BrowserWindow; controller: BrowserViewController } | null = null
  const getController = (): BrowserViewController => {
    if (deps.getController) {
      const injected = deps.getController()
      if (!injected) throw new Error('Browser is unavailable')
      return injected
    }
    const win = deps.getMainWindow()
    // Recreate when the window changed (macOS close-and-reactivate) or the
    // window the cached controller was built for is gone.
    if (bound && (bound.win !== win || bound.win.isDestroyed())) bound = null
    if (!bound) {
      if (!win) throw new Error('No main window')
      const make =
        deps.createController ??
        ((w: BrowserWindow) =>
          createBrowserViewController(w, {
            // View gone mid-control: release the lock now, not at run end.
            onViewClosed: () => {
              const holder = bridge.controllingConversationId()
              if (holder !== null) bridge.releaseControl(holder)
            },
          }))
      bound = { win, controller: make(win) }
    }
    return bound.controller
  }

  deps.ipcMain.handle(IPC.BROWSER_NAVIGATE, async (_event, raw: unknown) => {
    const request = browserNavigateRequestSchema.parse(raw)
    const result = getController().navigate(request.url)
    const verdict: BrowserNavigateResult =
      result.type === 'ok' ? { type: 'ok' } : { type: 'blocked', reason: result.reason }
    return browserNavigateResultSchema.parse(verdict)
  })

  deps.ipcMain.handle(IPC.BROWSER_HISTORY, async (_event, raw: unknown) => {
    const request = browserHistoryRequestSchema.parse(raw)
    getController().history(request.action)
  })

  deps.ipcMain.on(IPC.BROWSER_SET_BOUNDS, (_event, raw: unknown) => {
    // one-way `send` has no error channel — log-and-drop like other .on handlers
    const bounds = browserSetBoundsSchema.safeParse(raw)
    if (!bounds.success) {
      console.warn('[openpi:browser] ignored malformed BROWSER_SET_BOUNDS payload')
      return
    }
    getController().setBounds(bounds.data satisfies BrowserSetBounds)
  })

  deps.ipcMain.handle(IPC.BROWSER_SET_DEVICE, async (_event, raw: unknown) => {
    const request = browserSetDeviceSchema.parse(raw)
    getController().setDevice(request.preset satisfies BrowserSetDevice['preset'])
  })

  deps.ipcMain.handle(IPC.BROWSER_SET_MUTED, async (_event, raw: unknown) => {
    const request = browserSetMutedSchema.parse(raw)
    getController().setMuted(request.muted)
  })

  deps.ipcMain.handle(IPC.BROWSER_DEVTOOLS, async () => {
    const result = getController().toggleDevTools()
    return browserNavigateResultSchema.parse(result)
  })

  deps.ipcMain.handle(IPC.BROWSER_CLOSE, async () => {
    getController().close()
  })

  deps.ipcMain.handle(IPC.BROWSER_PICK_START, async () => {
    const result = await getController().pickStart()
    return browserPickStartResultSchema.parse(result)
  })

  deps.ipcMain.handle(IPC.BROWSER_PICK_CANCEL, async () => {
    getController().pickCancel()
  })

  const bridge =
    deps.agentBridge ??
    createBrowserAgentBridge({
      getController: () => {
        try {
          return getController()
        } catch {
          return null
        }
      },
      emit: (state) => {
        const win = deps.getMainWindow()
        if (win && !win.isDestroyed()) win.webContents.send(IPC.BROWSER_AGENT_STATE, state)
      },
    })
  initBrowserAgentBridge(bridge)
  setBrowserAgentNavGuard((url) => bridge.agentNavigationCheck(url))

  deps.ipcMain.handle(IPC.BROWSER_AGENT_STOP, async () => {
    bridge.releaseControl('user-stop')
  })

  deps.ipcMain.handle(IPC.BROWSER_AGENT_STATE_GET, async () =>
    browserAgentStateSchema.parse(bridge.state())
  )

  deps.ipcMain.handle(IPC.BROWSER_CONSOLE_ERRORS, async () =>
    browserConsoleErrorsResultSchema.parse({ entries: getController().consoleErrors() })
  )

  deps.ipcMain.handle(IPC.BROWSER_CAPTURE, async () => {
    const wc = deps.getCapturableWebContents
      ? deps.getCapturableWebContents()
      : getController().webContents()
    return browserCaptureResultSchema.parse(await captureBrowserPage(wc))
  })
}
