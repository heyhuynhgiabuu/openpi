import { z } from 'zod'
import type { DaemonClient } from './daemonClient'

export const pushStatusSchema = z.object({
  supported: z.boolean(),
  subscribed: z.boolean(),
  vapidPublicKey: z.string().nullable(),
  subscriptionCount: z.number().int().nonnegative(),
})

export type WebPushStatus = z.infer<typeof pushStatusSchema>

export const pushTestResultSchema = z.object({
  sent: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
})

export type WebPushTestResult = z.infer<typeof pushTestResultSchema>

const PRESENCE_HEARTBEAT_MS = 20_000
const IDLE_SUPPRESS_MS = 60_000

let activeClient: DaemonClient | null = null

export function registerWebPushClient(client: DaemonClient | null): void {
  activeClient = client
}

export function getActiveWebPushClient(): DaemonClient | null {
  return activeClient
}

export function isBrowserPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

export function isIosSafariNotStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  const ua = navigator.userAgent ?? ''
  const isIos = /iPad|iPhone|iPod/.test(ua)
  if (!isIos) return false
  const standaloneMedia = window.matchMedia?.('(display-mode: standalone)').matches === true
  // SAFETY: Safari on iOS exposes non-standard `navigator.standalone` boolean in PWA mode.
  const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true
  return !standaloneMedia && !navStandalone
}

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4)
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const buffer = new ArrayBuffer(raw.length)
  const out = new Uint8Array(buffer)
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i)
  return out
}

export async function getWebPushStatus(client: DaemonClient): Promise<WebPushStatus> {
  const status = await client.rpc('push.status', {}, pushStatusSchema)
  if (!status.subscribed || !isBrowserPushSupported()) return status
  if (Notification.permission !== 'granted') {
    return { ...status, subscribed: false }
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration('/')
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return { ...status, subscribed: false }
  } catch {
    return { ...status, subscribed: false }
  }
  return status
}

export async function sendTestWebPush(client: DaemonClient): Promise<WebPushTestResult> {
  return client.rpc('push.test', {}, pushTestResultSchema)
}

/**
 * Requests notification permission (must be called from a user gesture), registers
 * `/sw.js`, subscribes PushManager with the daemon's VAPID public key, and saves the
 * subscription via `push.subscribe`.
 */
function sameKeyBytes(existing: ArrayBuffer | null | undefined, expected: Uint8Array): boolean {
  if (!existing || existing.byteLength !== expected.byteLength) return false
  const view = new Uint8Array(existing)
  for (let i = 0; i < expected.length; i += 1) {
    if (view[i] !== expected[i]) return false
  }
  return true
}

export async function enableWebPush(client: DaemonClient): Promise<WebPushStatus> {
  if (!isBrowserPushSupported()) {
    throw new Error('Web Push is not supported in this browser.')
  }
  const permission =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.')
  }
  const status = await getWebPushStatus(client)
  if (!status.supported || !status.vapidPublicKey) {
    throw new Error('Push notifications are unavailable on this daemon.')
  }
  const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  const ready = await navigator.serviceWorker.ready
  const activeReg = ready ?? registration
  const expectedKey = base64UrlToUint8Array(status.vapidPublicKey)
  let subscription = await activeReg.pushManager.getSubscription()
  if (subscription && !sameKeyBytes(subscription.options?.applicationServerKey, expectedKey)) {
    await subscription.unsubscribe().catch(() => undefined)
    subscription = null
  }
  if (!subscription) {
    subscription = await activeReg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: expectedKey,
    })
  }
  const json = subscription.toJSON()
  const p256dh = json.keys?.p256dh
  const auth = json.keys?.auth
  if (!json.endpoint || !p256dh || !auth) {
    throw new Error('Browser returned an incomplete push subscription.')
  }
  await client.rpc('push.subscribe', {
    endpoint: json.endpoint,
    keys: { p256dh, auth },
  })
  return getWebPushStatus(client)
}

/**
 * Unsubscribes the current browser push subscription from both the daemon and PushManager.
 * Safe to call before clearing the device token on unpair.
 */
export async function disableWebPush(client: DaemonClient): Promise<void> {
  let subscription: PushSubscription | null = null
  if (isBrowserPushSupported()) {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/')
      subscription = (await reg?.pushManager.getSubscription()) ?? null
    } catch {
      subscription = null
    }
  }
  const endpoint = subscription?.endpoint
  try {
    await client.rpc('push.unsubscribe', endpoint ? { endpoint } : {})
  } finally {
    if (subscription) {
      await subscription.unsubscribe().catch(() => undefined)
    }
  }
}

function makeClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `tab-${crypto.randomUUID()}`
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Reports tab visibility/focus to `push.presence` on lifecycle events and a 20s heartbeat
 * while visible so the daemon suppresses redundant lock-screen pushes while the user is active.
 */
export function startPushPresence(client: DaemonClient): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined
  const clientId = makeClientId()
  let stopped = false
  let lastActivityAt = Date.now()

  const send = (visible: boolean, focused: boolean): void => {
    if (stopped) return
    void client
      .rpc('push.presence', { clientId, visible, focused }, undefined, { keepalive: true })
      .catch(() => undefined)
  }
  const syncNow = (): void => {
    const visible = document.visibilityState === 'visible'
    const activeRecently = Date.now() - lastActivityAt < IDLE_SUPPRESS_MS
    send(visible, visible && document.hasFocus() && activeRecently)
  }
  const onActivity = (): void => {
    const wasIdle = Date.now() - lastActivityAt >= IDLE_SUPPRESS_MS
    lastActivityAt = Date.now()
    if (wasIdle) syncNow()
  }
  const onFocus = (): void => {
    lastActivityAt = Date.now()
    syncNow()
  }
  const onPageHide = (): void => {
    send(false, false)
  }

  syncNow()
  document.addEventListener('visibilitychange', syncNow)
  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', syncNow)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pointerdown', onActivity, { passive: true })
  window.addEventListener('keydown', onActivity, { passive: true })
  window.addEventListener('touchstart', onActivity, { passive: true })
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') syncNow()
  }, PRESENCE_HEARTBEAT_MS)

  return () => {
    stopped = true
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', syncNow)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('blur', syncNow)
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pointerdown', onActivity)
    window.removeEventListener('keydown', onActivity)
    window.removeEventListener('touchstart', onActivity)
    void client
      .rpc('push.presence', { clientId, visible: false, focused: false }, undefined, {
        keepalive: true,
      })
      .catch(() => undefined)
  }
}
