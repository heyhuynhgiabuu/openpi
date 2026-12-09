import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore, hashDeviceToken } from '../electron/remote/devices'

let db: SqliteDatabase
let store: RemoteDeviceStore
let nowMs: number
let auth: RemoteAuth
const IP = '100.64.0.2'

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  store = await RemoteDeviceStore.open(db)
  nowMs = 1_700_000_000_000
  auth = new RemoteAuth(store, () => nowMs)
})

afterEach(async () => {
  await db.close()
})

async function beginAndPair(name = 'phone'): Promise<string> {
  const { code } = auth.beginPairing()
  const result = await auth.pair(code, name, IP)
  if (!result.ok) throw new Error(`pairing failed: ${result.reason}`)
  return result.deviceToken
}

describe('pairing', () => {
  it('issues a six-digit single-use code that yields a 256-bit token', async () => {
    const { code } = auth.beginPairing()
    expect(code).toMatch(/^\d{6}$/)

    const result = await auth.pair(code, 'phone', IP)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // base64url of 32 bytes is 43 characters.
    expect(result.deviceToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(hashDeviceToken(result.deviceToken)).toHaveLength(64)

    // Single use: the same code is dead after one success.
    const replay = await auth.pair(code, 'again', IP)
    expect(replay).toEqual({ ok: false, reason: 'bad_code' })
  })

  it('stores only the hash — the raw token never touches the database', async () => {
    const token = await beginAndPair()
    const row = await db.get<{ token_hash: string }>('select token_hash from remote_devices')
    expect(row?.token_hash).toBe(hashDeviceToken(token))
    expect(JSON.stringify(await db.all('select * from remote_devices'))).not.toContain(token)
  })

  it('refuses a wrong code without consuming the pending one', async () => {
    const { code } = auth.beginPairing()
    expect(await auth.pair('000001', 'phone', IP)).toEqual({ ok: false, reason: 'bad_code' })
    // Still pending: the correct code works on the next try.
    expect((await auth.pair(code, 'phone', IP)).ok).toBe(true)
  })

  it('expires the code after five minutes', async () => {
    const { code } = auth.beginPairing()
    nowMs += 5 * 60_000 + 1
    expect(await auth.pair(code, 'phone', IP)).toEqual({ ok: false, reason: 'bad_code' })
  })
})

describe('pairing rate limits', () => {
  it('cuts an IP off after five attempts in the window', async () => {
    auth.beginPairing()
    for (let attempt = 0; attempt < 5; attempt++) {
      await auth.pair('000001', 'phone', IP)
    }
    expect(await auth.pair('000001', 'phone', IP)).toEqual({ ok: false, reason: 'rate_limited' })
  })

  it('treats wrong and expired codes identically — no state oracle', async () => {
    const { code } = auth.beginPairing()
    expect(await auth.pair('000001', 'phone', IP)).toEqual({ ok: false, reason: 'bad_code' })
    nowMs += 5 * 60_000 + 1
    // Expired now, but the response must be indistinguishable from a wrong
    // code so the endpoint never reveals whether a pairing was pending.
    expect(await auth.pair(code, 'phone', IP)).toEqual({ ok: false, reason: 'bad_code' })
  })

  it('lifts the global lockout once the window passes', async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      await auth.pair('000001', `ip-${attempt}`, `100.64.0.${attempt + 1}`)
    }
    nowMs += 5 * 60_000 + 1
    const { code } = auth.beginPairing()
    expect((await auth.pair(code, 'phone', '100.64.9.9')).ok).toBe(true)
  })

  it('replaces a still-pending pairing when pairing begins again', async () => {
    const first = auth.beginPairing()
    const second = auth.beginPairing()
    expect(await auth.pair(first.code, 'phone', IP)).toEqual({ ok: false, reason: 'bad_code' })
    expect((await auth.pair(second.code, 'phone', IP)).ok).toBe(true)
  })

  it('locks everyone out after twenty attempts across IPs', async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      await auth.pair('000001', `ip-${attempt}`, `100.64.0.${attempt + 1}`)
    }
    const { code } = auth.beginPairing()
    expect(await auth.pair(code, 'phone', '100.64.9.9')).toEqual({
      ok: false,
      reason: 'rate_limited',
    })
  })
})

describe('token verification', () => {
  it('verifies a valid token and touches last-seen', async () => {
    const token = await beginAndPair()
    const device = await auth.verify(token)
    if (!device) throw new Error('expected the token to verify')
    expect(device.name).toBe('phone')
    expect(device.lastSeenAt).toBe(new Date(nowMs).toISOString())
  })

  it('rejects unknown tokens', async () => {
    await beginAndPair()
    expect(await auth.verify('not-a-real-token')).toBeNull()
  })

  it('rejects a revoked token immediately', async () => {
    const token = await beginAndPair()
    const device = await auth.verify(token)
    if (!device) throw new Error('expected the token to verify')

    expect(await store.revoke(device.id, new Date(nowMs))).toBe(true)
    expect(await auth.verify(token)).toBeNull()
  })
})
