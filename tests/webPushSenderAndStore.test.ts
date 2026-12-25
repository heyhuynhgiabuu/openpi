import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import type https from 'node:https'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it, vi } from 'vitest'
import { MAX_PUSH_SUBS_PER_DEVICE, PushStore } from '../daemon/pushStore'
import { RemoteDeviceStore } from '../server/remote/devices'
import { generateVapidKeyPair } from '../server/remote/webPushCrypto'
import {
  encodePushTopic,
  isValidPushTopic,
  sendWebPush,
  validatePushEndpointUrl,
} from '../server/remote/webPushSender'
import { createAesGcmCredentialCipher } from '../daemon/credentialCipher'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import { runMigrations } from '../server/session/sessionMigration'

function makeValidSubKeys() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  }
}

function makeFakeHttpsRequest(statusCode: number, bodyText = '') {
  const captured: { options?: https.RequestOptions; body?: Buffer } = {}
  const fn = ((
    options: https.RequestOptions,
    cb: (res: EventEmitter & { statusCode?: number }) => void
  ) => {
    captured.options = options
    const req = new EventEmitter() as EventEmitter & {
      end: (chunk?: Buffer) => void
      destroy: (err?: Error) => void
    }
    req.destroy = (err) => {
      if (err) req.emit('error', err)
    }
    req.end = (chunk?: Buffer) => {
      captured.body = chunk
      const res = new EventEmitter() as EventEmitter & { statusCode?: number }
      res.statusCode = statusCode
      cb(res)
      if (bodyText) res.emit('data', Buffer.from(bodyText, 'utf8'))
      res.emit('end')
    }
    return req
  }) as unknown as typeof https.request
  return { fn, captured }
}

describe('webPushSender SSRF & HTTP contract', () => {
  it('enforces strict HTTPS push-service allowlist and rejects lookalikes/IPs/ports', () => {
    expect(validatePushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc')).not.toBeNull()
    expect(validatePushEndpointUrl('https://web.push.apple.com/Qabc')).not.toBeNull()
    expect(validatePushEndpointUrl('https://wns2.notify.windows.com/w/1')).not.toBeNull()
    expect(
      validatePushEndpointUrl('https://updates.push.services.mozilla.com/wpush/v2/1')
    ).not.toBeNull()

    expect(validatePushEndpointUrl('http://fcm.googleapis.com/fcm/send/abc')).toBeNull()
    expect(validatePushEndpointUrl('https://fcm.googleapis.com:8443/fcm/send/abc')).toBeNull()
    expect(validatePushEndpointUrl('https://user:pass@fcm.googleapis.com/send')).toBeNull()
    expect(validatePushEndpointUrl('https://evil-fcm.googleapis.com/send')).toBeNull()
    expect(validatePushEndpointUrl('https://web.push.apple.com.evil.com/send')).toBeNull()
    expect(validatePushEndpointUrl('https://127.0.0.1/send')).toBeNull()
    expect(validatePushEndpointUrl('https://[::1]/send')).toBeNull()

    // Apple APNs rejects non-canonical / len%4===1 base64url Topic strings (e.g. 9-char 'coca-test').
    expect(isValidPushTopic('coca-test')).toBe(false)
    expect(isValidPushTopic('coca-gate')).toBe(false)
    expect(isValidPushTopic(encodePushTopic('coca:gate'))).toBe(true)
    expect(isValidPushTopic(encodePushTopic('coca:inbox'))).toBe(true)
    expect(isValidPushTopic(encodePushTopic('coca:test'))).toBe(true)
  })

  it('blocks private DNS resolution before socket connect and treats 3xx as error / 410 as gone', async () => {
    const keys = generateVapidKeyPair()
    const sub = makeValidSubKeys()
    const fakeReq = vi.fn()

    const ssrfBlocked = await sendWebPush(
      {
        endpoint: 'https://web.push.apple.com/Q1',
        p256dh: sub.p256dh,
        auth: sub.auth,
        payload: '{"kind":"gate","tag":"g1"}',
        vapidKeys: keys,
        vapidSubject: 'https://coca.hbuu.tech',
        ttlSeconds: 300,
        urgency: 'high',
        topic: 'coca-gate',
      },
      {
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
        requestFn: fakeReq as unknown as typeof https.request,
      }
    )
    expect(ssrfBlocked.ok).toBe(false)
    expect(fakeReq).not.toHaveBeenCalled()

    const { fn: okReq, captured } = makeFakeHttpsRequest(201)
    const gateTopic = encodePushTopic('coca:gate')
    const okRes = await sendWebPush(
      {
        endpoint: 'https://web.push.apple.com/Q1',
        p256dh: sub.p256dh,
        auth: sub.auth,
        payload: '{"kind":"gate","tag":"g1"}',
        vapidKeys: keys,
        vapidSubject: 'https://coca.hbuu.tech',
        ttlSeconds: 300,
        urgency: 'high',
        topic: gateTopic,
      },
      {
        lookupFn: async () => [{ address: '17.57.144.22', family: 4 }],
        requestFn: okReq,
      }
    )
    expect(okRes).toEqual({ ok: true, status: 201 })
    expect(captured.options?.agent).toBe(false)
    expect(typeof captured.options?.lookup).toBe('function')
    const hdrs = captured.options?.headers as Record<string, string>
    expect(hdrs['Content-Encoding']).toBe('aes128gcm')
    expect(hdrs.TTL).toBe('300')
    expect(hdrs.Urgency).toBe('high')
    expect(hdrs.Topic).toBe(gateTopic)

    const { fn: redirReq } = makeFakeHttpsRequest(302)
    const redirRes = await sendWebPush(
      {
        endpoint: 'https://web.push.apple.com/Q1',
        p256dh: sub.p256dh,
        auth: sub.auth,
        payload: '{"kind":"gate","tag":"g1"}',
        vapidKeys: keys,
        vapidSubject: 'https://coca.hbuu.tech',
        ttlSeconds: 300,
        urgency: 'high',
      },
      {
        lookupFn: async () => [{ address: '17.57.144.22', family: 4 }],
        requestFn: redirReq,
      }
    )
    expect(redirRes).toMatchObject({ ok: false, gone: false, status: 302 })

    const { fn: goneReq } = makeFakeHttpsRequest(410, 'expired')
    const goneRes = await sendWebPush(
      {
        endpoint: 'https://web.push.apple.com/Q1',
        p256dh: sub.p256dh,
        auth: sub.auth,
        payload: '{"kind":"gate","tag":"g1"}',
        vapidKeys: keys,
        vapidSubject: 'https://coca.hbuu.tech',
        ttlSeconds: 300,
        urgency: 'high',
      },
      {
        lookupFn: async () => [{ address: '17.57.144.22', family: 4 }],
        requestFn: goneReq,
      }
    )
    expect(goneRes).toMatchObject({ ok: false, gone: true, status: 410 })
  })
})

describe('PushStore encryption, caps, and device-role join', () => {
  it('persists encrypted VAPID keys across instances, fails closed without cipher, enforces caps and role join', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      await runMigrations(db)
      const devices = await RemoteDeviceStore.open(db)
      const ownerId = await devices.create('iPhone', 'h-owner', new Date(), 'owner')
      const viewerId = await devices.create('Guest', 'h-viewer', new Date(), 'viewer')
      const revokedId = await devices.create('Old', 'h-revoked', new Date(), 'owner')
      await devices.revoke(revokedId, new Date())

      const cipher = createAesGcmCredentialCipher({
        active: { keyId: 'k1', key: crypto.randomBytes(32) },
      })
      const store1 = new PushStore(db, cipher)
      const firstKeys = await store1.getOrCreateVapidKeys()
      expect(firstKeys).not.toBeNull()

      // Fresh PushStore instance decrypts SQLite Uint8Array BLOB cleanly.
      const store2 = new PushStore(db, cipher)
      const loadedKeys = await store2.getOrCreateVapidKeys()
      if (!firstKeys) throw new Error('Expected VAPID keys')
      expect(loadedKeys?.publicKey).toBe(firstKeys.publicKey)
      expect(loadedKeys?.privateKeyDer.equals(firstKeys.privateKeyDer)).toBe(true)

      // Unavailable cipher fails closed.
      const lockedCipher: CredentialCipher = {
        isAvailable: async () => false,
        encrypt: async () => {
          throw new Error('locked')
        },
        decrypt: async () => {
          throw new Error('locked')
        },
      }
      expect(await new PushStore(db, lockedCipher).getOrCreateVapidKeys()).toBeNull()

      // Enforce per-device limit (5) and allow upsert on existing endpoint.
      const sub = makeValidSubKeys()
      for (let i = 0; i < MAX_PUSH_SUBS_PER_DEVICE; i += 1) {
        const res = await store2.upsertSubscription({
          deviceId: ownerId,
          endpoint: `https://web.push.apple.com/dev-${i}`,
          p256dh: sub.p256dh,
          auth: sub.auth,
        })
        expect(res).toEqual({ ok: true })
      }
      const sixth = await store2.upsertSubscription({
        deviceId: ownerId,
        endpoint: 'https://web.push.apple.com/dev-overflow',
        p256dh: sub.p256dh,
        auth: sub.auth,
      })
      expect(sixth).toEqual({ ok: false, reason: 'device_limit' })

      // Upserting an existing endpoint succeeds (re-pair same browser).
      const rePair = await store2.upsertSubscription({
        deviceId: ownerId,
        endpoint: 'https://web.push.apple.com/dev-0',
        p256dh: sub.p256dh,
        auth: sub.auth,
      })
      expect(rePair).toEqual({ ok: true })

      // Transferring another device's endpoint onto a device already at its 5-sub cap is rejected.
      await store2.upsertSubscription({
        deviceId: viewerId,
        endpoint: 'https://web.push.apple.com/viewer-sub',
        p256dh: sub.p256dh,
        auth: sub.auth,
      })
      const transferOverflow = await store2.upsertSubscription({
        deviceId: ownerId,
        endpoint: 'https://web.push.apple.com/viewer-sub',
        p256dh: sub.p256dh,
        auth: sub.auth,
      })
      expect(transferOverflow).toEqual({ ok: false, reason: 'device_limit' })

      // Viewer & revoked subscriptions are never returned by listDeliverableSubscriptions().
      await store2.upsertSubscription({
        deviceId: revokedId,
        endpoint: 'https://web.push.apple.com/revoked-sub',
        p256dh: sub.p256dh,
        auth: sub.auth,
      })
      const deliverable = await store2.listDeliverableSubscriptions()
      expect(deliverable.every((s) => s.deviceId === ownerId)).toBe(true)
      expect(deliverable).toHaveLength(MAX_PUSH_SUBS_PER_DEVICE)
    } finally {
      await db.close()
    }
  })
})
