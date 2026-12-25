// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import { getWebPushStatus, startPushPresence } from '../src/lib/daemon/webPush'

const origNotification = Object.getOwnPropertyDescriptor(globalThis, 'Notification')
const origPushManager = Object.getOwnPropertyDescriptor(window, 'PushManager')
const origServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (origNotification) Object.defineProperty(globalThis, 'Notification', origNotification)
  else Reflect.deleteProperty(globalThis, 'Notification')
  if (origPushManager) Object.defineProperty(window, 'PushManager', origPushManager)
  else Reflect.deleteProperty(window, 'PushManager')
  if (origServiceWorker) Object.defineProperty(navigator, 'serviceWorker', origServiceWorker)
  else Reflect.deleteProperty(navigator, 'serviceWorker')
})

function installPushGlobals(permission: NotificationPermission, sub: { endpoint: string } | null) {
  Object.defineProperty(globalThis, 'Notification', {
    configurable: true,
    value: { permission },
  })
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    value: function PushManager() {},
  })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: vi.fn(async () => ({
        pushManager: { getSubscription: vi.fn(async () => sub) },
      })),
    },
  })
}

describe('webPush browser reconciliation and idle-resume presence', () => {
  it('reconciles getWebPushStatus against browser permission and PushManager subscription', async () => {
    const serverStatus = {
      supported: true,
      subscribed: true,
      vapidPublicKey: 'BEl-test-key',
      subscriptionCount: 1,
    }
    // SAFETY: test double supplies only `rpc` invoked by `getWebPushStatus`.
    const client = { rpc: vi.fn(async () => serverStatus) } as unknown as DaemonClient

    installPushGlobals('denied', { endpoint: 'https://web.push.apple.com/1' })
    expect((await getWebPushStatus(client)).subscribed).toBe(false)

    installPushGlobals('granted', null)
    expect((await getWebPushStatus(client)).subscribed).toBe(false)

    installPushGlobals('granted', { endpoint: 'https://web.push.apple.com/1' })
    expect((await getWebPushStatus(client)).subscribed).toBe(true)
  })

  it('sends immediate push.presence update when user activity resumes after >= 60s idle', () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    const calls: Array<{ visible: boolean; focused: boolean }> = []
    // SAFETY: test double supplies only `rpc` invoked by `startPushPresence`.
    const client = {
      rpc: vi.fn(async (_method: string, params?: { visible: boolean; focused: boolean }) => {
        if (params) calls.push({ visible: params.visible, focused: params.focused })
        return { ok: true }
      }),
    } as unknown as DaemonClient

    const stop = startPushPresence(client)
    try {
      expect(calls).toEqual([{ visible: true, focused: true }])
      // After 60s idle, heartbeat reports focused: false.
      vi.advanceTimersByTime(60_000)
      expect(calls.at(-1)).toEqual({ visible: true, focused: false })

      // Pointer activity resumes focus immediately without waiting 20s for next heartbeat.
      const beforeCount = calls.length
      window.dispatchEvent(new Event('pointerdown'))
      expect(calls.length).toBe(beforeCount + 1)
      expect(calls.at(-1)).toEqual({ visible: true, focused: true })
    } finally {
      stop()
    }
  })
})
