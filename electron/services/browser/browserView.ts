/**
 * browserView.ts — one lazily-created WebContentsView per main window for the
 * in-app Browser tab. The view is owned by Electron main: the renderer only
 * sends intent (bounds, navigate, history) over IPC; state flows back via
 * BROWSER_STATE events.
 */
import { app, session, WebContentsView } from 'electron'
import type { BrowserWindow, Input, Rectangle } from 'electron'
import type {
  BrowserConsoleEntry,
  BrowserDevicePreset,
  BrowserHistoryRequest,
  BrowserNavigateResult,
  BrowserPickResult,
  BrowserSetBounds,
  BrowserShortcut,
  BrowserState,
} from '../../../src/lib/ipc'
import { IPC } from '../../../src/lib/ipc'
import { userNavigationAllowed, type NavigationVerdict } from './browserPolicy'
import { createCdpSessionManager, type CdpSessionManager } from './cdpSession'
import { createConsoleRing } from './consoleRing'
import { attachBrowserContextMenu } from './browserMenu'
import { createElementPicker } from './elementPicker'
import {
  BROWSER_PARTITION,
  guardBrowserApp,
  guardBrowserContents,
  guardBrowserSession,
} from './browserSession'

interface DeviceSpec {
  width: number
  height: number
}

const DEVICE_SPECS: Record<Exclude<BrowserDevicePreset, 'responsive'>, DeviceSpec> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 900 },
}

const SHORTCUT_MAP: ReadonlyMap<string, BrowserShortcut['key']> = new Map([
  ['meta+shift+p', 'command-palette'],
  ['ctrl+shift+p', 'command-palette'],
  ['meta+w', 'close-tab'],
  ['ctrl+w', 'close-tab'],
  ['meta+l', 'focus-url'],
  ['ctrl+l', 'focus-url'],
  ['meta+r', 'reload-page'],
  ['ctrl+r', 'reload-page'],
])

// Registry of live controllers keyed by their window's renderer webContents id,
// so renderer teardown (reload, crash, a late `closed`) closes only that
// renderer's guest view — a reloaded renderer has no Browser tab to hide it.
const liveControllers = new Map<number, BrowserViewController>()

/** Close the browser view owned by the renderer being released. */
export function closeBrowserViewForRenderer(webContentsId: number): void {
  liveControllers.get(webContentsId)?.close()
}

export interface BrowserViewController {
  navigate(input: string): NavigationVerdict
  history(action: BrowserHistoryRequest['action']): void
  setBounds(bounds: BrowserSetBounds): void
  setDevice(preset: BrowserDevicePreset): void
  toggleDevTools(): BrowserNavigateResult
  pickStart(): ReturnType<ReturnType<typeof createElementPicker>['start']>
  pickCancel(): void
  close(): void
  exists(): boolean
  webContents(): WebContentsView['webContents'] | null
  cdp(): CdpSessionManager
  consoleErrors(): BrowserConsoleEntry[]
}

function inputShortcutKey(input: Input): string | null {
  if (input.type !== 'keyDown') return null
  const parts: string[] = []
  if (input.meta) parts.push('meta')
  if (input.control) parts.push('ctrl')
  if (input.shift) parts.push('shift')
  if (input.alt) parts.push('alt')
  parts.push(input.key.toLowerCase())
  return parts.join('+')
}

function clampRect(rect: Rectangle, container: Rectangle): Rectangle {
  const width = Math.min(rect.width, container.width)
  const height = Math.min(rect.height, container.height)
  return {
    x: Math.max(container.x, Math.min(rect.x, container.x + container.width - width)),
    y: Math.max(container.y, Math.min(rect.y, container.y + container.height - height)),
    width,
    height,
  }
}

export function createBrowserViewController(
  mainWindow: BrowserWindow,
  deps?: {
    /** The guest view was closed (user close or window teardown). */
    onViewClosed?: () => void
  }
): BrowserViewController {
  const ownerId = mainWindow.webContents.id
  let view: WebContentsView | null = null
  let lastBounds: BrowserSetBounds | null = null
  let devicePreset: BrowserDevicePreset = 'responsive'

  const cdp = createCdpSessionManager({ contents: () => view?.webContents ?? null })
  const emitPickResult = (r: BrowserPickResult) => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.BROWSER_PICK_RESULT, r)
  }
  const ring = createConsoleRing({ onChange: () => sendStateDebounced() })
  const picker = createElementPicker({ cdp, emit: emitPickResult })

  // Console chatter bursts during page load — collapse pushes to 250 ms.
  let stateTimer: NodeJS.Timeout | null = null
  const sendState = () => {
    if (!view || mainWindow.isDestroyed()) return
    const wc = view.webContents
    const state: BrowserState = {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      consoleErrorCount: ring.count(),
    }
    mainWindow.webContents.send(IPC.BROWSER_STATE, state)
  }
  const sendStateDebounced = () => {
    if (stateTimer) return
    stateTimer = setTimeout(() => {
      stateTimer = null
      sendState()
    }, 250)
  }

  const applyBounds = () => {
    if (!view || !lastBounds || mainWindow.isDestroyed()) return
    // setBounds is window-relative — clamp against the content size at
    // origin (0,0), NOT getContentBounds() which is in screen coordinates.
    const [cw, ch] = mainWindow.getContentSize()
    const content: Rectangle = { x: 0, y: 0, width: cw, height: ch }
    const zoom = mainWindow.webContents.getZoomFactor() || 1
    const scaled: Rectangle = {
      x: Math.round(lastBounds.x * zoom),
      y: Math.round(lastBounds.y * zoom),
      width: Math.round(lastBounds.width * zoom),
      height: Math.round(lastBounds.height * zoom),
    }
    // Device presets with fixed logical sizes: prefer the preset size when it
    // fits the window, otherwise clamp to the available bounds (chosen over
    // scaling the viewport — simplest correct behaviour for v1).
    let target = scaled
    if (devicePreset !== 'responsive') {
      const spec = DEVICE_SPECS[devicePreset]
      const width = Math.min(spec.width, scaled.width)
      const height = Math.min(spec.height, scaled.height)
      target = {
        x: scaled.x + Math.round((scaled.width - width) / 2),
        y: scaled.y + Math.round((scaled.height - height) / 2),
        width,
        height,
      }
    }
    view.setBounds(clampRect(target, content))
    view.setVisible(lastBounds.visible)
  }

  const ensure = (): WebContentsView => {
    if (view) return view
    guardBrowserSession(session.fromPartition(BROWSER_PARTITION))
    guardBrowserApp(app)
    view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        navigateOnDragDrop: false,
        safeDialogs: true,
        devTools: true,
      },
    })
    const wc = view.webContents
    guardBrowserContents(wc)
    ring.attach(wc)
    attachBrowserContextMenu(wc, {
      emit: emitPickResult,
      pickStart: () => void picker.start(),
      openDevTools: () => void controller.toggleDevTools(),
      agentControlled: () => cdp.holder() === 'agent',
      page: () => ({ url: wc.getURL(), title: wc.getTitle() }),
    })
    wc.on('did-navigate', sendState)
    wc.on('did-navigate-in-page', sendState)
    wc.on('page-title-updated', sendState)
    wc.on('did-start-loading', sendState)
    wc.on('did-stop-loading', sendState)
    wc.on('before-input-event', (event, input) => {
      const chord = inputShortcutKey(input)
      const key = chord === null ? undefined : SHORTCUT_MAP.get(chord)
      if (key === undefined) return
      event.preventDefault()
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.BROWSER_SHORTCUT, { key } satisfies BrowserShortcut)
      }
    })
    mainWindow.contentView.addChildView(view)
    applyBounds()
    return view
  }

  const controller: BrowserViewController = {
    navigate(input) {
      const verdict = userNavigationAllowed(input)
      if (verdict.type !== 'ok') return verdict
      void ensure()
        .webContents.loadURL(verdict.url)
        .catch(() => undefined)
      return verdict
    },
    history(action) {
      if (!view) return
      const nav = view.webContents.navigationHistory
      switch (action) {
        case 'back':
          if (nav.canGoBack()) nav.goBack()
          break
        case 'forward':
          if (nav.canGoForward()) nav.goForward()
          break
        case 'reload':
          view.webContents.reload()
          break
        case 'stop':
          view.webContents.stop()
          break
        default: {
          const neverAction: never = action
          throw new Error(`Unknown browser history action: ${String(neverAction)}`)
        }
      }
      sendState()
    },
    setBounds(bounds) {
      lastBounds = bounds
      applyBounds()
    },
    setDevice(preset) {
      devicePreset = preset
      applyBounds()
    },
    toggleDevTools() {
      // DevTools would silently detach the agent's debugger — refuse while it holds control.
      if (cdp.holder() === 'agent') {
        return { type: 'blocked', reason: 'The agent is controlling the browser' }
      }
      const wc = ensure().webContents
      if (wc.isDevToolsOpened()) wc.closeDevTools()
      else wc.openDevTools({ mode: 'detach' })
      return { type: 'ok' }
    },
    pickStart: () => picker.start(),
    pickCancel: () => picker.cancel(),
    close() {
      picker.cancel()
      if (!view) return
      if (!mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view)
      if (!view.webContents.isDestroyed()) view.webContents.close()
      view = null
      // A re-created view must start fresh — no stale rect/device flash.
      lastBounds = null
      devicePreset = 'responsive'
      deps?.onViewClosed?.()
    },
    exists: () => view !== null,
    webContents: () => (view ? view.webContents : null),
    cdp: () => cdp,
    consoleErrors: () => ring.snapshot(20),
  }

  mainWindow.on('closed', () => {
    const hadView = view !== null
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
    view = null
    lastBounds = null
    liveControllers.delete(ownerId)
    if (hadView) deps?.onViewClosed?.()
  })
  liveControllers.set(ownerId, controller)
  return controller
}
