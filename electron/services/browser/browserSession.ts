/**
 * browserSession.ts — deny-by-default guards on the Browser tab's dedicated
 * partition (persist:openpi-browser). windowHost's attachPreviewSecurityGuards
 * only covers the default session; this installs equivalent guards once on
 * the browser partition plus per-webContents guards on each guest view.
 */
import type { Session, WebContents } from 'electron'
import { userNavigationAllowed } from './browserPolicy'

export const BROWSER_PARTITION = 'persist:openpi-browser'

const guardedSessions = new WeakSet<Session>()
const guardedContents = new WeakSet<WebContents>()

/**
 * Install session-level policy once per partition: all permission requests
 * and checks denied, device permissions denied, downloads cancelled.
 * Exported seam for tests — accepts the Session-shaped object directly.
 */
export function guardBrowserSession(ses: Session): void {
  if (guardedSessions.has(ses)) return
  guardedSessions.add(ses)

  ses.setPermissionRequestHandler?.((_wc, _permission, callback) => {
    callback(false)
  })
  ses.setPermissionCheckHandler?.(() => false)
  ses.setDevicePermissionHandler?.(() => false)
  ses.on('will-download', (event) => {
    event.preventDefault()
  })
}

/**
 * Install per-guest guards once per webContents: certificate errors always
 * rejected, popups denied (allowed URLs load in the same view), and
 * will-navigate / will-redirect / will-frame-navigate run the shared policy.
 */
export function guardBrowserContents(wc: WebContents): void {
  if (guardedContents.has(wc)) return
  guardedContents.add(wc)

  wc.on('certificate-error', (event, _url, _error, _certificate, callback) => {
    event.preventDefault()
    callback(false)
  })

  wc.setWindowOpenHandler((details) => {
    const verdict = userNavigationAllowed(details.url)
    if (verdict.type === 'ok' && !wc.isDestroyed()) {
      void wc.loadURL(verdict.url).catch(() => undefined)
    }
    return { action: 'deny' }
  })

  const preventIfBlocked = (event: { preventDefault(): void }, url: string) => {
    if (userNavigationAllowed(url).type !== 'ok') event.preventDefault()
  }
  wc.on('will-navigate', (event) => preventIfBlocked(event, event.url))
  wc.on('will-redirect', (event) => preventIfBlocked(event, event.url))
  wc.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) preventIfBlocked(details, details.url)
  })
}
