import path from 'node:path'
import {
  BrowserWindow,
  ipcMain,
  safeStorage,
  session,
  shell,
  type App,
  type IpcMainInvokeEvent,
} from 'electron'
import { z } from 'zod'
import { createElectronSafeStorageCipher } from './credentials/credentialStore'
import type { DaemonAttachTarget } from './daemonAttachConfig'
import { startDaemonAttachProxy, type RunningAttachProxy } from './daemonAttachProxy'
import { createAttachTokenController } from './daemonAttachTokenStore'
import { dockIconPath } from './shellEnv'
import { buildAppMenu } from './windowHost'
import { attachWindowStateSaver, loadWindowState } from './windowState'

const ATTACH_PARTITION = 'openpi-attach'
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'clipboard-read'])
const saveTokenSchema = z.string().min(1).max(512)

function isAllowedOrigin(rawUrl: string, expectedOrigin: string): boolean {
  try {
    return new URL(rawUrl).origin === expectedOrigin
  } catch {
    return false
  }
}

export interface StartedAttachMode {
  createWindow(): void
  stop(): Promise<void>
}

/**
 * Launches OpenPi Electron as a hardened thin shell attached to an external `openpi-daemon`.
 * Never acquires `daemon.lock`, never opens `openpi.sqlite`, never exposes `window.openpi`,
 * and never kills the external daemon process on quit.
 */
export async function startElectronAttachMode(options: {
  readonly app: App
  readonly currentDir: string
  readonly target: DaemonAttachTarget
}): Promise<StartedAttachMode> {
  const { app, currentDir, target } = options
  let proxy: RunningAttachProxy | null = null
  let attachWindow: BrowserWindow | null = null
  let ipcRegistered = false

  if (target.kind === 'unix') {
    proxy = await startDaemonAttachProxy(target.socketPath)
  }
  const allowedOrigin = proxy ? proxy.origin : target.kind === 'http' ? target.origin : ''
  const attachSession = session.fromPartition(ATTACH_PARTITION)
  let tokenController: ReturnType<typeof createAttachTokenController>

  const assertTrustedSender = (event: IpcMainInvokeEvent): void => {
    if (!attachWindow || attachWindow.isDestroyed()) {
      throw new Error('Unauthorized attach IPC sender')
    }
    const { webContents } = attachWindow
    if (
      event.sender !== webContents ||
      event.senderFrame !== webContents.mainFrame ||
      !isAllowedOrigin(event.senderFrame.url, allowedOrigin)
    ) {
      throw new Error('Unauthorized attach IPC sender')
    }
  }

  const registerAttachIpc = (): void => {
    if (ipcRegistered) return
    ipcRegistered = true
    ipcMain.handle('openpi:attach:load-token', (event) => {
      assertTrustedSender(event)
      return tokenController.loadToken()
    })
    ipcMain.handle('openpi:attach:save-token', (event, raw: unknown) => {
      assertTrustedSender(event)
      const token = saveTokenSchema.parse(raw)
      return tokenController.saveToken(token)
    })
    ipcMain.handle('openpi:attach:clear-token', (event) => {
      assertTrustedSender(event)
      return tokenController.clearToken()
    })
  }

  const createWindow = (): void => {
    if (attachWindow && !attachWindow.isDestroyed()) {
      attachWindow.focus()
      return
    }
    if (process.platform === 'darwin') app.dock?.setIcon(dockIconPath())
    buildAppMenu()
    registerAttachIpc()

    const saved = loadWindowState()
    const additionalArguments = target.kind === 'unix' ? ['--openpi-attach-local-socket'] : []
    const win = new BrowserWindow({
      x: saved.x,
      y: saved.y,
      width: saved.width,
      height: saved.height,
      minWidth: 900,
      minHeight: 600,
      title: 'OpenPi (Attached)',
      titleBarStyle: 'hiddenInset',
      backgroundColor: '#151517',
      webPreferences: {
        preload: path.resolve(currentDir, '../preload/attach.js'),
        partition: ATTACH_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments,
      },
    })
    attachWindow = win
    if (saved.isMaximized) win.maximize()
    if (saved.isFullScreen) win.setFullScreen(true)
    attachWindowStateSaver(win)

    const wc = win.webContents
    wc.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp')
    wc.setWindowOpenHandler((details) => {
      try {
        const parsed = new URL(details.url)
        if (
          (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
          !parsed.username &&
          !parsed.password
        ) {
          void shell.openExternal(parsed.href).catch(() => undefined)
        }
      } catch {
        // Ignore invalid external URLs.
      }
      return { action: 'deny' }
    })
    wc.on('will-navigate', (event, url) => {
      if (!isAllowedOrigin(url, allowedOrigin)) event.preventDefault()
    })
    wc.on('will-redirect', (event, url) => {
      if (!isAllowedOrigin(url, allowedOrigin)) event.preventDefault()
    })
    wc.on('will-frame-navigate', (details) => {
      if (!details.isMainFrame || !isAllowedOrigin(details.url, allowedOrigin)) {
        details.preventDefault()
      }
    })
    const ses = wc.session
    ses?.setPermissionCheckHandler?.((_wc, permission, requestingOrigin, details) => {
      if (details.isMainFrame === false || !isAllowedOrigin(requestingOrigin, allowedOrigin)) {
        return false
      }
      return ALLOWED_PERMISSIONS.has(permission)
    })
    ses?.setPermissionRequestHandler?.((_wc, permission, callback, details) => {
      if (details.isMainFrame === false || !isAllowedOrigin(details.requestingUrl, allowedOrigin)) {
        callback(false)
        return
      }
      callback(ALLOWED_PERMISSIONS.has(permission))
    })
    win.on('closed', () => {
      if (attachWindow === win) attachWindow = null
    })
    void win.loadURL(allowedOrigin)
  }

  const stop = async (): Promise<void> => {
    if (ipcRegistered) {
      ipcMain.removeHandler('openpi:attach:load-token')
      ipcMain.removeHandler('openpi:attach:save-token')
      ipcMain.removeHandler('openpi:attach:clear-token')
      ipcRegistered = false
    }
    const activeProxy = proxy
    proxy = null
    if (activeProxy) {
      await attachSession.cookies
        .remove(activeProxy.origin, activeProxy.proxyCookieName)
        .catch(() => undefined)
      await activeProxy.stop()
    }
  }

  try {
    if (proxy) {
      await attachSession.cookies.set({
        url: allowedOrigin,
        name: proxy.proxyCookieName,
        value: proxy.proxySecret,
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
      })
    }
    tokenController = createAttachTokenController({
      targetKey: target.targetKey,
      userDataDir: app.getPath('userData'),
      cipher: createElectronSafeStorageCipher(safeStorage),
      localTokenPath: target.kind === 'unix' ? target.tokenPath : undefined,
    })
    createWindow()
  } catch (err) {
    await stop()
    throw err
  }
  return { createWindow, stop }
}
