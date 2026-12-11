import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Event, MenuItemConstructorOptions } from 'electron'
import { BrowserWindow, Menu } from 'electron'
import { IPC } from '../../src/lib/ipc'
import type { SessionIndexStore } from '../session/sessionIndex'
import { clearPreviewSlotsForOwner, isActivePreviewUrl, PREVIEW_SCHEME } from './previewProtocol'
import type { PtyHost } from './ptyHost'
import { appIconPath } from './shellEnv'
import { attachWindowStateSaver, loadWindowState } from './windowState'

type PtyHostInstance = InstanceType<typeof PtyHost>

interface CreateWindowOptions {
  currentDir: string
  getPtyHost: () => Promise<PtyHostInstance>
  getSessionIndex: () => SessionIndexStore | null
  onWindowReady: () => void
  showDeferredWorkspace: (workspacePath: string) => void | Promise<void>
  refreshSessionIndex: () => Promise<void>
  onClosed: () => void
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' as const },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'pasteAndMatchStyle' as const },
        { role: 'delete' as const },
        { role: 'selectAll' as const },
        { type: 'separator' as const },
        {
          label: 'Find',
          accelerator: 'CmdOrCtrl+F',
          click: (_item, focusedWindow) => {
            if (focusedWindow instanceof BrowserWindow && !focusedWindow.isDestroyed()) {
              focusedWindow.webContents.send(IPC.FILE_FIND_SHORTCUT)
            }
          },
        },
      ],
    },
    { role: 'viewMenu' as const },
    { role: 'windowMenu' as const },
  ]
  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
}

function isAllowedRendererNavigation(targetUrl: string, expectedUrl: string): boolean {
  try {
    const target = new URL(targetUrl)
    const expected = new URL(expectedUrl)
    if (expected.protocol === 'http:' || expected.protocol === 'https:') {
      return target.origin === expected.origin
    }
    return target.href === expected.href
  } catch {
    return false
  }
}

const ALLOWED_MAIN_PERMISSIONS = new Set(['clipboard-sanitized-write', 'clipboard-read'])

function isAllowedSubframeResourceUrl(rawUrl: string): boolean {
  return rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')
}

function attachPreviewSecurityGuards(mainWindow: BrowserWindow, rendererUrl: string): void {
  const { webContents } = mainWindow
  webContents.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp')

  webContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) {
      if (!isAllowedRendererNavigation(details.url, rendererUrl)) details.preventDefault()
      return
    }
    const selfInitiated = details.frame !== null && details.initiator === details.frame
    if (selfInitiated || !isActivePreviewUrl(details.url)) {
      details.preventDefault()
    }
  })

  const ses = webContents.session
  if (!ses) return

  ses.setPermissionCheckHandler?.((_wc, permission, requestingOrigin, details) => {
    if (
      details.isMainFrame === false ||
      requestingOrigin === 'null' ||
      requestingOrigin.startsWith(`${PREVIEW_SCHEME}:`) ||
      details.requestingUrl?.startsWith(`${PREVIEW_SCHEME}:`)
    ) {
      return false
    }
    return ALLOWED_MAIN_PERMISSIONS.has(permission)
  })

  ses.setPermissionRequestHandler?.((_wc, permission, callback, details) => {
    if (
      details.isMainFrame === false ||
      details.requestingUrl.startsWith(`${PREVIEW_SCHEME}:`) ||
      details.requestingUrl === 'about:blank'
    ) {
      callback(false)
      return
    }
    callback(ALLOWED_MAIN_PERMISSIONS.has(permission))
  })

  ses.webRequest?.onBeforeRequest((details, callback) => {
    if (details.resourceType === 'subFrame') {
      callback({ cancel: !isActivePreviewUrl(details.url) })
      return
    }
    const fromSubframe =
      details.frame !== undefined &&
      details.frame !== null &&
      details.webContents !== undefined &&
      details.frame !== details.webContents.mainFrame
    const fromOpaqueOrPreview =
      details.initiatorOrigin === 'null' ||
      Boolean(details.initiatorOrigin?.startsWith(`${PREVIEW_SCHEME}:`))
    if ((fromSubframe || fromOpaqueOrPreview) && !isAllowedSubframeResourceUrl(details.url)) {
      callback({ cancel: true })
      return
    }
    callback({ cancel: false })
  })
}

export function createMainWindow(options: CreateWindowOptions): BrowserWindow {
  buildAppMenu()

  const saved = loadWindowState()
  const mainWindow = new BrowserWindow({
    x: saved.x,
    y: saved.y,
    width: saved.width,
    height: saved.height,
    minWidth: 900,
    minHeight: 600,
    title: 'OpenPi',
    icon: appIconPath(),
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#151517',
    webPreferences: {
      preload: path.resolve(options.currentDir, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (saved.isMaximized) mainWindow.maximize()
  if (saved.isFullScreen) mainWindow.setFullScreen(true)
  attachWindowStateSaver(mainWindow)

  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (
      input.type === 'keyDown' &&
      input.key.toLowerCase() === 'f' &&
      (input.meta || input.control)
    ) {
      mainWindow.webContents.send(IPC.FILE_FIND_SHORTCUT)
    }
  })

  const rendererFile = path.resolve(options.currentDir, '../renderer/index.html')
  const rendererUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(rendererFile).href
  const preventExternalNavigation = (event: Event, targetUrl: string) => {
    if (!isAllowedRendererNavigation(targetUrl, rendererUrl)) event.preventDefault()
  }
  mainWindow.webContents.on('will-navigate', preventExternalNavigation)
  mainWindow.webContents.on('will-redirect', preventExternalNavigation)
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  attachPreviewSecurityGuards(mainWindow, rendererUrl)

  const webContentsId = mainWindow.webContents.id

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(rendererFile)
  }

  mainWindow.webContents.once('did-finish-load', () => {
    options.onWindowReady()
    void options.getPtyHost().then((pty) => pty.setSender(mainWindow.webContents))

    mainWindow.webContents.send(IPC.SESSION_INDEX_UPDATED)

    void Promise.resolve(options.getSessionIndex()?.getLastWorkspace())
      .then((lastWorkspace) => {
        if (lastWorkspace) {
          void options.showDeferredWorkspace(lastWorkspace)
        } else {
          void options.refreshSessionIndex()
        }
      })
      .catch(() => undefined)
  })

  mainWindow.on('closed', () => {
    clearPreviewSlotsForOwner(webContentsId)
    options.onClosed()
  })
  return mainWindow
}
