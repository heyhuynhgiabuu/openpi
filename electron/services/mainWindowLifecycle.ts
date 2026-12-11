/**
 * mainWindowLifecycle — single owner of "which window do main-process services talk to" and
 * of releasing per-renderer resources.
 *
 * On macOS the app outlives its window: `activate` creates a new BrowserWindow, and Cmd+R or a
 * renderer crash replaces the document inside the same webContents (same id). Each of those must
 * re-bind services and release what the previous document owned (PTYs, view subscriptions,
 * preview slots), or the new renderer gets no SESSION_READY and old resources leak.
 */

import type { BrowserWindow } from 'electron'
import { IPC } from '../../src/lib/ipc'
import { setSessionHostMainWindow } from '../session/sessionWindow'
import { setAgentReviewWindow } from './agentReviewStore'
import { setMainWindow } from './notificationHost'
import { bindWebContents } from './workbenchContext'

export interface MainWindowLifecycleDeps {
  /** Mirror of the current window for main.ts getters (`mainWindow`). */
  onCurrentWindowChanged(win: BrowserWindow | null): void
  getCurrentWindow(): BrowserWindow | null
  /** True when a navigation targets the OpenPi renderer document (load or reload). */
  isRendererDocumentUrl(url: string): boolean
  /** Release everything the renderer document identified by `webContentsId` owned. */
  releaseRenderer(webContentsId: number): void
  /** Runs after every completed renderer load, initial and reload alike. */
  onRendererLoaded(win: BrowserWindow): void
}

export function bindWindowServices(win: BrowserWindow | null): void {
  setMainWindow(win)
  setSessionHostMainWindow(win)
  setAgentReviewWindow(win)
  bindWebContents(win?.webContents ?? null)
}

export function attachMainWindowLifecycle(win: BrowserWindow, deps: MainWindowLifecycleDeps): void {
  const webContents = win.webContents
  // Captured now: webContents cannot be read once the window is destroyed.
  const webContentsId = webContents.id
  bindWindowServices(win)
  deps.onCurrentWindowChanged(win)

  // Fires before the new document exists, so nothing the next renderer creates is released.
  webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return
    if (!deps.isRendererDocumentUrl(details.url)) return
    deps.releaseRenderer(webContentsId)
  })
  webContents.on('render-process-gone', () => deps.releaseRenderer(webContentsId))
  webContents.on('did-finish-load', () => deps.onRendererLoaded(win))

  win.on('closed', () => {
    deps.releaseRenderer(webContentsId)
    // A late `closed` from an old window must not unbind a newer one.
    if (deps.getCurrentWindow() !== win) return
    bindWindowServices(null)
    deps.onCurrentWindowChanged(null)
  })
}

export interface RendererLoadedDeps {
  warmup(): void
  setPtySender(win: BrowserWindow): void
  /** Re-send state that only changes on file edits (the artifact TODO list). */
  resendArtifacts(): void
  resendActiveSessionReady(): boolean
  /** Latest in-flight session start (true on success), or null when none is running. */
  sessionStartSettled(): Promise<boolean> | null
  getLastWorkspace(): Promise<string | null>
  showDeferredWorkspace(workspacePath: string): void | Promise<void>
  refreshSessionIndex(): Promise<void>
}

/**
 * Hydrate a freshly loaded renderer. An active session survives reload/reopen in main, so it is
 * re-sent. A session that is still starting sends its own SESSION_READY on success; if it fails we
 * hydrate again once it settles. With neither, restore the last workspace (which also re-resolves
 * deferred model defaults).
 */
export function hydrateRenderer(win: BrowserWindow, deps: RendererLoadedDeps): void {
  deps.warmup()
  deps.setPtySender(win)
  if (!win.isDestroyed()) win.webContents.send(IPC.SESSION_INDEX_UPDATED)
  deps.resendArtifacts()
  hydrateSession(win, deps)
}

function hydrateSession(win: BrowserWindow, deps: RendererLoadedDeps): void {
  if (win.isDestroyed() || deps.resendActiveSessionReady()) return
  const pending = deps.sessionStartSettled()
  if (pending) {
    void pending.then((started) => {
      // A superseded start resolves true; keep waiting on the newer one.
      if (!started || deps.sessionStartSettled()) hydrateSession(win, deps)
    })
    return
  }
  void deps
    .getLastWorkspace()
    .then((lastWorkspace) => {
      if (lastWorkspace) return deps.showDeferredWorkspace(lastWorkspace)
      return deps.refreshSessionIndex()
    })
    .catch(() => undefined)
}
