/**
 * mainWindowWiring — connects the pure window lifecycle to OpenPi's concrete hosts.
 * Kept separate from main.ts (size budget) and from mainWindowLifecycle.ts (testability).
 */

import type { BrowserWindow } from 'electron'
import type { DurableMainHost } from '../session/durableMainHost'
import * as sessionHost from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import { resendSessionReady } from '../session/sessionWindow'
import { getPtyHost, hasPtyHost } from './mainHosts'
import { attachMainWindowLifecycle, hydrateRenderer } from './mainWindowLifecycle'
import { clearPreviewSlotsForOwner } from './previewProtocol'
import { createMainWindow, isRendererDocumentUrl } from './windowHost'
import { closeBrowserViewForRenderer } from './browser/browserView'

export interface MainWindowWiringDeps {
  currentDir: string
  getMainWindow(): BrowserWindow | null
  setMainWindow(win: BrowserWindow | null): void
  getDurableMainHost(): DurableMainHost | null
  getSessionIndex(): SessionIndexStore | null
  resendArtifacts(): void
}

/** Create the main window and attach lifecycle handling; safe to call again on macOS `activate`. */
export function openMainWindow(deps: MainWindowWiringDeps): void {
  attachMainWindowLifecycle(createMainWindow({ currentDir: deps.currentDir }), {
    onCurrentWindowChanged: deps.setMainWindow,
    getCurrentWindow: deps.getMainWindow,
    isRendererDocumentUrl: (url) => isRendererDocumentUrl(url, deps.currentDir),
    releaseRenderer: (webContentsId) => {
      // Single-window app: every PTY belongs to the renderer being torn down.
      if (hasPtyHost()) void getPtyHost().then((pty) => pty.closeAll())
      clearPreviewSlotsForOwner(webContentsId)
      // The reloaded renderer has no Browser tab — destroy the native view.
      closeBrowserViewForRenderer(webContentsId)
      void deps.getDurableMainHost()?.cleanupSender(webContentsId)
    },
    onRendererLoaded: (win) =>
      hydrateRenderer(win, {
        warmup: () =>
          void deps
            .getDurableMainHost()
            ?.warmup()
            .then(() => deps.getDurableMainHost()?.replayPendingUiGates())
            .then(() => sessionHost.refreshSessionIndex()),
        setPtySender: (w) =>
          void getPtyHost().then((pty) => {
            if (!w.isDestroyed()) pty.setSender(w.webContents)
          }),
        resendArtifacts: deps.resendArtifacts,
        // Only a live session is re-sent; a deferred workspace re-resolves its defaults instead.
        resendActiveSessionReady: () =>
          resendSessionReady(sessionHost.getSessionState()?.cwd ?? null),
        sessionStartSettled: sessionHost.sessionStartSettled,
        getLastWorkspace: async () => (await deps.getSessionIndex()?.getLastWorkspace()) ?? null,
        showDeferredWorkspace: sessionHost.showDeferredWorkspace,
        refreshSessionIndex: sessionHost.refreshSessionIndex,
      }),
  })
}
