import crypto from 'node:crypto'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it, vi } from 'vitest'
import { PushService } from '../daemon/pushService'
import { PushStore } from '../daemon/pushStore'
import { createDaemonPushWiring } from '../daemon/pushWiring'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import type { WebPushSendParams, WebPushSendResult } from '../server/remote/webPushSender'
import { createAesGcmCredentialCipher } from '../daemon/credentialCipher'
import { runMigrations } from '../server/session/sessionMigration'
import { PREAPPLY_REVIEW_MARKER } from '../src/lib/extensionUiTypes'

function makeValidSubKeys() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  }
}

describe('PushService delayed dispatch, presence suppression, and lifecycle', () => {
  it('delays gate push, cancels on dismissal, suppresses only for non-viewer focus, skips needs_input, and prunes 410', async () => {
    vi.useFakeTimers()
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      await runMigrations(db)
      const devices = await RemoteDeviceStore.open(db)
      const ownerId = await devices.create('iPhone', 'h-owner', new Date(), 'owner')
      const store = new PushStore(
        db,
        createAesGcmCredentialCipher({ active: { keyId: 'k1', key: crypto.randomBytes(32) } })
      )
      const sub = makeValidSubKeys()
      await store.upsertSubscription({
        deviceId: ownerId,
        endpoint: 'https://web.push.apple.com/sub-1',
        p256dh: sub.p256dh,
        auth: sub.auth,
      })

      const sent: WebPushSendParams[] = []
      let nextResult: WebPushSendResult = { ok: true, status: 201 }
      let pending = true
      const service = new PushService({
        store,
        vapidSubject: 'https://coca.hbuu.tech',
        isGatePending: () => pending,
        delayMs: 7_000,
        sendFn: async (params) => {
          sent.push(params)
          return nextResult
        },
      })

      // Viewer presence must NEVER suppress owner pushes.
      service.updatePresence({
        deviceId: 999,
        role: 'viewer',
        clientId: 'tab-viewer',
        visible: true,
        focused: true,
      })
      expect(service.hasActiveForegroundClient()).toBe(false)

      // Gate dismissed before 7s does not send.
      service.scheduleGatePush({
        id: 'gate-fast',
        method: 'confirm',
        title: 'Run cmd',
        message: 'rm -rf tmp',
      })
      vi.advanceTimersByTime(3_000)
      service.cancelGatePush('gate-fast')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(sent).toHaveLength(0)

      // Gate still pending after 7s sends opaque payload (no command/title leak).
      service.scheduleGatePush({
        id: 'gate-slow',
        method: 'confirm',
        title: 'SECRET_REPO_TITLE',
        message: 'SECRET_BASH_CMD',
      })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(sent).toHaveLength(1)
      expect(sent[0]?.payload).not.toContain('SECRET')
      expect(JSON.parse(sent[0]?.payload ?? '{}')).toMatchObject({ kind: 'gate' })

      // `input` gate with PREAPPLY_REVIEW_MARKER on placeholder also triggers delayed push.
      service.scheduleGatePush({
        id: 'gate-preapply',
        method: 'input',
        title: 'Review patch',
        placeholder: `${PREAPPLY_REVIEW_MARKER}v1`,
      })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(sent).toHaveLength(2)

      // Visible-but-unfocused Mac window does NOT suppress push; visible+focused DOES suppress.
      service.updatePresence({
        deviceId: ownerId,
        role: 'owner',
        clientId: 'tab-1',
        visible: true,
        focused: false,
      })
      expect(service.hasActiveForegroundClient()).toBe(false)

      service.updatePresence({
        deviceId: ownerId,
        role: 'owner',
        clientId: 'tab-1',
        visible: true,
        focused: true,
      })
      expect(service.hasActiveForegroundClient()).toBe(true)
      service.scheduleGatePush({
        id: 'gate-suppressed',
        method: 'confirm',
        title: 'Run',
        message: 'ls',
      })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(sent).toHaveLength(2)

      // Manual push.test bypasses focus suppression and sends directly to the device.
      const testRes = await service.sendTestPush(ownerId)
      expect(testRes).toEqual({ sent: 1, failed: 0, lastError: null })
      expect(sent).toHaveLength(3)

      // Clear owner presence; `needs_input` & `aborted` are skipped (no double-push), `finished` fires & prunes 410.
      service.updatePresence({
        deviceId: ownerId,
        role: 'owner',
        clientId: 'tab-1',
        visible: false,
        focused: false,
      })
      service.scheduleInboxPush({
        conversationId: 1,
        sessionPath: 'durable://1',
        kind: 'needs_input',
        title: 't',
        reason: null,
        snippet: 's',
        createdAt: '2026-12-25T00:00:00Z',
      })
      service.scheduleInboxPush({
        conversationId: 1,
        sessionPath: 'durable://1',
        kind: 'aborted',
        title: 't',
        reason: null,
        snippet: 's',
        createdAt: '2026-12-25T00:00:00Z',
      })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(sent).toHaveLength(3)

      nextResult = { ok: false, gone: true, status: 410, error: 'HTTP 410' }
      service.scheduleInboxPush({
        conversationId: 1,
        sessionPath: 'durable://1',
        kind: 'finished',
        title: 'Done',
        reason: null,
        snippet: 'Finished',
        createdAt: '2026-12-25T00:00:00Z',
      })
      await vi.advanceTimersByTimeAsync(7_000)
      expect(sent).toHaveLength(4)
      expect(await store.countForDevice(ownerId)).toBe(0)

      pending = false
      service.close()
    } finally {
      vi.useRealTimers()
      await db.close()
    }
  })

  it('catches and logs store rejections inside delayed gate/inbox timers without crashing', async () => {
    vi.useFakeTimers()
    const logs: string[] = []
    const failingStore = {
      listDeliverableSubscriptions: vi.fn(async () => {
        throw new Error('SQLITE_FULL: disk full')
      }),
    } as unknown as PushStore
    const service = new PushService({
      store: failingStore,
      vapidSubject: 'https://coca.hbuu.tech',
      isGatePending: () => true,
      delayMs: 1_000,
      log: (_level, text) => logs.push(text),
    })
    try {
      service.scheduleGatePush({ id: 'g-err', method: 'confirm', title: 't', message: 'm' })
      service.scheduleInboxPush({
        conversationId: 1,
        sessionPath: 'durable://1',
        kind: 'finished',
        title: 't',
        reason: null,
        snippet: 's',
        createdAt: '2026-12-25T00:00:00Z',
      })
      await vi.advanceTimersByTimeAsync(1_500)
      expect(
        logs.some((l) => l.includes('failed to dispatch gate alert') && l.includes('SQLITE_FULL'))
      ).toBe(true)
      expect(
        logs.some((l) => l.includes('failed to dispatch inbox alert') && l.includes('SQLITE_FULL'))
      ).toBe(true)
    } finally {
      service.close()
      vi.useRealTimers()
    }
  })

  it('prunes subscriptions on device revoke and role downgrade to viewer via pushWiring', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      await runMigrations(db)
      const devices = await RemoteDeviceStore.open(db)
      const auth = new RemoteAuth(devices)
      const ownerId = await devices.create('Mac', 'h-owner', new Date(), 'owner')
      const opId = await devices.create('iPhone', 'h-op', new Date(), 'operator')
      const uiEvents = createDaemonUiEventController(new GateRegistry())
      const wiring = createDaemonPushWiring({
        db,
        cipher: createAesGcmCredentialCipher({
          active: { keyId: 'k1', key: crypto.randomBytes(32) },
        }),
        auth,
        uiEvents,
        allowedOrigins: ['https://coca.hbuu.tech'],
      })

      const subMethod = wiring.methods.find(([name]) => name === 'push.subscribe')?.[1]
      const statusMethod = wiring.methods.find(([name]) => name === 'push.status')?.[1]
      expect(subMethod?.access).toBe('gate')
      expect(statusMethod?.access).toBe('read')

      const keys = makeValidSubKeys()
      await subMethod?.handler(
        { endpoint: 'https://web.push.apple.com/op-1', keys },
        { deviceId: opId, role: 'operator' }
      )
      const before = (await statusMethod?.handler({}, { deviceId: opId, role: 'operator' })) as {
        subscribed: boolean
      }
      expect(before.subscribed).toBe(true)

      // Viewer role sees supported: false.
      const viewerStatus = (await statusMethod?.handler(
        {},
        { deviceId: ownerId, role: 'viewer' }
      )) as {
        supported: boolean
      }
      expect(viewerStatus.supported).toBe(false)

      // Downgrading operator -> viewer immediately deletes subscriptions.
      await auth.setDeviceRole(opId, 'viewer')
      await vi.waitFor(async () => {
        const rows = await db.all('select id from push_subscriptions where device_id = ?', opId)
        expect(rows).toHaveLength(0)
      })
      wiring.close()
    } finally {
      await db.close()
    }
  })
})
