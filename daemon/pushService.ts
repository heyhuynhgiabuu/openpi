import type { DeviceRole } from '../server/remote/devices'
import {
  encodePushTopic,
  sendWebPush,
  type PushUrgency,
  type WebPushSendParams,
  type WebPushSendResult,
} from '../server/remote/webPushSender'
import type { NotificationCapture } from '../server/session/notificationCapture'
import { PREAPPLY_REVIEW_MARKER } from '../src/lib/extensionUiTypes'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import type { PushStore, PushSubscriptionRecord } from './pushStore'

export const PUSH_DELAY_MS = 7_000
export const PRESENCE_TTL_MS = 45_000
export const MAX_PRESENCE_TABS_PER_DEVICE = 8

interface PresenceEntry {
  readonly visible: boolean
  readonly focused: boolean
  readonly updatedAt: number
}

export interface PushServiceOptions {
  readonly store: PushStore
  readonly vapidSubject: string
  readonly isGatePending: (gateId: string) => boolean
  readonly sendFn?: (params: WebPushSendParams) => Promise<WebPushSendResult>
  readonly now?: () => number
  readonly delayMs?: number
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}

function isPushableGate(request: ExtensionUiRequest): boolean {
  if (
    request.method === 'confirm' ||
    request.method === 'ask_question' ||
    request.method === 'preapply_review'
  ) {
    return true
  }
  if (request.method === 'input' && request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER)) {
    return true
  }
  return false
}

function isPushableInboxNotification(input: NotificationCapture): boolean {
  // Skip `needs_input` (handled directly by gate push to avoid double-push) and `aborted`.
  return input.kind !== 'needs_input' && input.kind !== 'aborted'
}

export class PushService {
  private readonly store: PushStore
  private readonly vapidSubject: string
  private readonly isGatePending: (gateId: string) => boolean
  private readonly sendFn: (params: WebPushSendParams) => Promise<WebPushSendResult>
  private readonly now: () => number
  private readonly delayMs: number
  private readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
  private readonly presence = new Map<number, Map<string, PresenceEntry>>()
  private readonly gateTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly inboxTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private closed = false

  constructor(options: PushServiceOptions) {
    this.store = options.store
    this.vapidSubject = options.vapidSubject
    this.isGatePending = options.isGatePending
    this.sendFn = options.sendFn ?? ((params) => sendWebPush(params))
    this.now = options.now ?? Date.now
    this.delayMs = options.delayMs ?? PUSH_DELAY_MS
    this.log = options.log
  }

  /**
   * Records tab visibility/focus for a paired device. Viewer devices are ignored so
   * read-only viewers can never suppress owner/operator push alerts.
   */
  updatePresence(params: {
    readonly deviceId: number
    readonly role: DeviceRole | undefined
    readonly clientId: string
    readonly visible: boolean
    readonly focused: boolean
  }): void {
    if (this.closed || (params.role !== 'owner' && params.role !== 'operator')) return
    const now = this.now()
    let tabs = this.presence.get(params.deviceId)
    if (!tabs) {
      tabs = new Map()
      this.presence.set(params.deviceId, tabs)
    }
    this.pruneDevicePresence(tabs, now)
    if (!tabs.has(params.clientId) && tabs.size >= MAX_PRESENCE_TABS_PER_DEVICE) {
      const oldestKey = tabs.keys().next().value
      if (oldestKey !== undefined) tabs.delete(oldestKey)
    }
    tabs.delete(params.clientId)
    tabs.set(params.clientId, {
      visible: params.visible,
      focused: params.focused,
      updatedAt: now,
    })
  }

  /** True when at least one active non-viewer tab is both visible and actively focused. */
  hasActiveForegroundClient(): boolean {
    const now = this.now()
    for (const [deviceId, tabs] of this.presence) {
      this.pruneDevicePresence(tabs, now)
      if (tabs.size === 0) {
        this.presence.delete(deviceId)
        continue
      }
      for (const entry of tabs.values()) {
        if (entry.visible && entry.focused) return true
      }
    }
    return false
  }

  private pruneDevicePresence(tabs: Map<string, PresenceEntry>, now: number): void {
    for (const [clientId, entry] of tabs) {
      if (now - entry.updatedAt > PRESENCE_TTL_MS) tabs.delete(clientId)
    }
  }

  dropDevice(deviceId: number): void {
    this.presence.delete(deviceId)
    void this.store.removeByDevice(deviceId).catch((err: unknown) => {
      this.log?.(
        'warn',
        `[push] failed to prune subscriptions for device ${deviceId}: ${String(err)}`
      )
    })
  }

  scheduleGatePush(request: ExtensionUiRequest): void {
    if (this.closed || !isPushableGate(request)) return
    this.cancelGatePush(request.id)
    const timer = setTimeout(() => {
      this.gateTimers.delete(request.id)
      if (this.closed || !this.isGatePending(request.id)) return
      if (this.hasActiveForegroundClient()) return
      void this.dispatchOpaque({
        kind: 'gate',
        tag: `gate-${request.id.slice(0, 24)}`,
        topic: encodePushTopic('coca:gate'),
        ttlSeconds: 300,
        urgency: 'high',
      }).catch((err: unknown) => {
        this.log?.(
          'warn',
          `[push] failed to dispatch gate alert: ${err instanceof Error ? err.message : String(err)}`
        )
      })
    }, this.delayMs)
    timer.unref?.()
    this.gateTimers.set(request.id, timer)
  }

  cancelGatePush(gateId: string): void {
    const timer = this.gateTimers.get(gateId)
    if (!timer) return
    clearTimeout(timer)
    this.gateTimers.delete(gateId)
  }

  scheduleInboxPush(input: NotificationCapture): void {
    if (this.closed || !isPushableInboxNotification(input)) return
    const key = `${input.sessionPath}:${input.kind}`
    const existing = this.inboxTimers.get(key)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.inboxTimers.delete(key)
      if (this.closed || this.hasActiveForegroundClient()) return
      void this.dispatchOpaque({
        kind: 'inbox',
        tag: 'coca-inbox',
        topic: encodePushTopic('coca:inbox'),
        ttlSeconds: 3600,
        urgency: 'normal',
      }).catch((err: unknown) => {
        this.log?.(
          'warn',
          `[push] failed to dispatch inbox alert: ${err instanceof Error ? err.message : String(err)}`
        )
      })
    }, this.delayMs)
    timer.unref?.()
    this.inboxTimers.set(key, timer)
  }

  async sendTestPush(
    deviceId: number
  ): Promise<{ sent: number; failed: number; lastError: string | null }> {
    const vapidKeys = await this.store.getOrCreateVapidKeys()
    if (!vapidKeys) {
      return { sent: 0, failed: 0, lastError: 'Web Push VAPID key is unavailable.' }
    }
    const subs = await this.store.listForDevice(deviceId)
    return this.deliverToSubscriptions(subs, {
      kind: 'inbox',
      tag: 'coca-test',
      topic: encodePushTopic('coca:test'),
      ttlSeconds: 300,
      urgency: 'high',
    })
  }

  async dispatchOpaque(params: {
    readonly kind: 'gate' | 'inbox'
    readonly tag: string
    readonly topic: string
    readonly ttlSeconds: number
    readonly urgency: PushUrgency
  }): Promise<void> {
    if (this.closed) return
    const subs = await this.store.listDeliverableSubscriptions()
    await this.deliverToSubscriptions(subs, params)
  }

  private async deliverToSubscriptions(
    subs: readonly PushSubscriptionRecord[],
    params: {
      readonly kind: 'gate' | 'inbox'
      readonly tag: string
      readonly topic: string
      readonly ttlSeconds: number
      readonly urgency: PushUrgency
    }
  ): Promise<{ sent: number; failed: number; lastError: string | null }> {
    if (this.closed || subs.length === 0) return { sent: 0, failed: 0, lastError: null }
    const vapidKeys = await this.store.getOrCreateVapidKeys()
    if (!vapidKeys) return { sent: 0, failed: 0, lastError: 'VAPID keys unavailable' }
    const payload = JSON.stringify({ kind: params.kind, tag: params.tag })
    let sent = 0
    let failed = 0
    let lastError: string | null = null
    await Promise.all(
      subs.map(async (sub) => {
        const result = await this.sendFn({
          endpoint: sub.endpoint,
          p256dh: sub.p256dh,
          auth: sub.auth,
          payload,
          vapidKeys,
          vapidSubject: this.vapidSubject,
          ttlSeconds: params.ttlSeconds,
          urgency: params.urgency,
          topic: params.topic,
        })
        if (result.ok) {
          sent += 1
          await this.store.markUsed(sub.id, this.now()).catch(() => undefined)
          return
        }
        failed += 1
        lastError = result.error
        this.log?.('warn', `[push] delivery failed for device #${sub.deviceId}: ${result.error}`)
        if (result.gone) {
          await this.store.removeById(sub.id).catch(() => undefined)
          return
        }
        await this.store.markError(sub.id, result.error).catch(() => undefined)
      })
    )
    return { sent, failed, lastError }
  }

  close(): void {
    this.closed = true
    for (const timer of this.gateTimers.values()) clearTimeout(timer)
    this.gateTimers.clear()
    for (const timer of this.inboxTimers.values()) clearTimeout(timer)
    this.inboxTimers.clear()
    this.presence.clear()
  }
}
