/**
 * browserSession.ts — deny-by-default guards on the Browser tab's dedicated
 * partition (persist:openpi-browser). windowHost's attachPreviewSecurityGuards
 * only covers the default session; this installs equivalent guards once on
 * the browser partition plus per-webContents guards on each guest view.
 */
import type { App, Session, WebContents } from 'electron'
import { userNavigationAllowed } from './browserPolicy'

export const BROWSER_PARTITION = 'persist:openpi-browser'

const guardedSessions = new WeakSet<Session>()
const guardedContents = new WeakSet<WebContents>()
const guardedApps = new WeakSet<App>()

// Requests to any other protocol — file:, openpi-preview:, chrome:, devtools:,
// localfile: — are cancelled for the main frame, subframes and subresources.
const ALLOWED_REQUEST_PROTOCOLS: ReadonlySet<string> = new Set([
  'http:',
  'https:',
  'ws:',
  'wss:',
  'data:',
  'blob:',
])

/**
 * Install session-level policy once per partition: all permission requests
 * and checks denied, device permissions denied, downloads cancelled.
 * Exported seam for tests — accepts the Session-shaped object directly.
 */
export function guardBrowserSession(ses: Session): void {
  if (guardedSessions.has(ses)) return
  guardedSessions.add(ses)

  ses.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false)
  })
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', (event) => {
    event.preventDefault()
  })
  ses.webRequest.onBeforeRequest((details, callback) => {
    let protocol = ''
    try {
      protocol = new URL(details.url).protocol
    } catch {
      protocol = ''
    }
    // devtools: is allowed only when the requester is NOT a guarded guest —
    // that is the DevTools front-end's own webContents (and browser-internal
    // requests with no webContents). A guest page can never load devtools:
    // URLs, since its requests always carry the guarded webContents.
    const guestRequest =
      details.webContents !== undefined && isGuardedBrowserContents(details.webContents)
    const allowed =
      ALLOWED_REQUEST_PROTOCOLS.has(protocol) || (protocol === 'devtools:' && !guestRequest)
    callback(allowed ? {} : { cancel: true })
  })
}

/**
 * While an agent conversation controls the guest view, in-page navigations it
 * causes (clicking links, submitting forms via Input.*, redirects) are
 * re-checked by this callback — registered once by the IPC layer, which owns
 * the browserAgentBridge. Return `allow` to defer to the normal user policy.
 */
export type AgentNavGuard = (url: string) => { type: 'allow' } | { type: 'block'; reason: string }

let agentNavGuard: AgentNavGuard | null = null

export function setBrowserAgentNavGuard(guard: AgentNavGuard | null): void {
  agentNavGuard = guard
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

  // Same policy as the main window: never reveal the local IP via WebRTC.
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')

  // A page's beforeunload must not trap navigation.
  wc.on('will-prevent-unload', (event) => {
    event.preventDefault()
  })

  wc.setWindowOpenHandler((details) => {
    // Popups are always denied. An allowed target folds into the same view
    // only when the opener is same-origin with the current page — Electron's
    // details carry no opener frame, so the referrer origin stands in: a
    // cross-origin frame's open reports that frame's origin and is denied.
    // An empty referrer (rel=noreferrer target=_blank links) is also denied,
    // so such links do not open.
    const verdict = userNavigationAllowed(details.url)
    let sameOrigin = false
    if (details.referrer.url !== '') {
      try {
        sameOrigin = new URL(details.referrer.url).origin === new URL(wc.getURL()).origin
      } catch {
        sameOrigin = false
      }
    }
    if (verdict.type === 'ok' && sameOrigin && !wc.isDestroyed()) {
      void wc.loadURL(verdict.url).catch(() => undefined)
    }
    return { action: 'deny' }
  })

  const preventIfBlocked = (event: { preventDefault(): void }, url: string) => {
    if (agentNavGuard?.(url).type === 'block') {
      event.preventDefault()
      return
    }
    if (userNavigationAllowed(url).type !== 'ok') event.preventDefault()
  }
  wc.on('will-navigate', (event) => preventIfBlocked(event, event.url))
  wc.on('will-redirect', (event) => preventIfBlocked(event, event.url))
  wc.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) preventIfBlocked(details, details.url)
  })
}

/**
 * Whether a webContents is a guarded Browser guest — used by the app-level
 * select-client-certificate handler to scope the decline to browser guests.
 */
export function isGuardedBrowserContents(wc: WebContents): boolean {
  return guardedContents.has(wc)
}

/**
 * App-level client-certificate policy, installed once: a site may request a
 * TLS client certificate only from a guarded browser guest's webContents —
 * decline it explicitly so the request does not stall waiting for a pick.
 */
export function guardBrowserApp(app: App): void {
  if (guardedApps.has(app)) return
  guardedApps.add(app)
  app.on('select-client-certificate', (event, webContents, _url, _list, callback) => {
    if (webContents !== null && isGuardedBrowserContents(webContents)) {
      event.preventDefault()
      callback()
    }
  })
}
