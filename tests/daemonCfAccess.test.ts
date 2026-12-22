import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createCfAccessVerifier,
  normalizeCfAccessTeam,
  resolveCfAccessPair,
} from '../daemon/cfAccess'
import { PtyWsServer } from '../daemon/ptyWs'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

const keys1 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keys2 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pubJwk1 = {
  ...keys1.publicKey.export({ format: 'jwk' }),
  kid: 'k1',
  alg: 'RS256',
  use: 'sig',
}
const pubJwk2 = {
  ...keys2.publicKey.export({ format: 'jwk' }),
  kid: 'k2',
  alg: 'RS256',
  use: 'sig',
}

function makeJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey = keys1.privateKey,
  algOverride?: 'none' | 'hmac'
): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const input = `${h}.${p}`
  if (algOverride === 'none') return `${input}.`
  if (algOverride === 'hmac') return `${input}.${Buffer.from('fake-hs256').toString('base64url')}`
  const sig = sign('RSA-SHA256', Buffer.from(input, 'ascii'), privateKey).toString('base64url')
  return `${input}.${sig}`
}

function mockReq(token?: string | string[]) {
  return {
    headers: token === undefined ? {} : { 'cf-access-jwt-assertion': token },
  } as unknown as import('node:http').IncomingMessage
}

let activeServer: RunningRemoteServer | null = null
let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeServer?.stop()
  activeServer = null
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('daemon/cfAccess', () => {
  it('normalizes team domains and rejects SSRF or half-configured pairs', () => {
    expect(normalizeCfAccessTeam('MyTeam')).toBe('myteam.cloudflareaccess.com')
    expect(normalizeCfAccessTeam('myteam.cloudflareaccess.com')).toBe('myteam.cloudflareaccess.com')
    for (const bad of [
      '',
      'https://myteam.cloudflareaccess.com',
      'myteam.evil.com',
      'myteam.cloudflareaccess.com:8443',
      'myteam.cloudflareaccess.com/cdn-cgi',
      'bad team',
    ]) {
      expect(() => normalizeCfAccessTeam(bad)).toThrow()
    }
    expect(resolveCfAccessPair(undefined, undefined)).toBeUndefined()
    expect(() => resolveCfAccessPair('myteam', undefined)).toThrow(/both/i)
    expect(() => resolveCfAccessPair(undefined, 'aud-1')).toThrow(/both/i)
    expect(resolveCfAccessPair('myteam', 'aud-1')).toEqual({
      team: 'myteam.cloudflareaccess.com',
      aud: 'aud-1',
    })
  })

  it('verifies RS256 claims, skew, key rotation, coalescing, and fails closed with 503', async () => {
    let clockMs = 1_700_000_000_000
    const nowSec = Math.floor(clockMs / 1000)
    let jwksKeys = [pubJwk1]
    let failFetch = false
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error')
      if (failFetch) throw new Error('network down')
      return new Response(JSON.stringify({ keys: jwksKeys }), { status: 200 })
    })
    const verifier = createCfAccessVerifier(
      { team: 'myteam', aud: 'aud-expected' },
      {
        fetchImpl: fetchMock,
        now: () => clockMs,
        minRefreshIntervalMs: 30_000,
      }
    )

    const validJwt = makeJwt(
      { alg: 'RS256', kid: 'k1' },
      { iss: verifier.issuer, aud: ['other', 'aud-expected'], exp: nowSec + 300, nbf: nowSec - 10 }
    )
    // Cold fetch coalesces concurrent calls.
    const [r1, r2] = await Promise.all([
      verifier.verifyRequest(mockReq(validJwt)),
      verifier.verifyRequest(mockReq(validJwt)),
    ])
    expect(r1).toEqual({ ok: true })
    expect(r2).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Skew tolerance: exp 59s ago OK; 61s ago rejected.
    expect(
      (
        await verifier.verifyRequest(
          mockReq(
            makeJwt(
              { alg: 'RS256', kid: 'k1' },
              { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec - 59 }
            )
          )
        )
      ).ok
    ).toBe(true)
    expect(
      await verifier.verifyRequest(
        mockReq(
          makeJwt(
            { alg: 'RS256', kid: 'k1' },
            { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec - 61 }
          )
        )
      )
    ).toEqual({ ok: false, status: 403, error: 'cf_access_invalid' })

    // Reject none, HS256, crit, wrong iss, wrong aud, future nbf, array header, oversized token.
    for (const badReq of [
      mockReq(undefined),
      mockReq(['a', 'b']),
      mockReq('x'.repeat(8193)),
      mockReq(
        makeJwt(
          { alg: 'none', kid: 'k1' },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60 },
          undefined,
          'none'
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'HS256', kid: 'k1' },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60 },
          undefined,
          'hmac'
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1', crit: ['exp'] },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60 }
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1' },
          { iss: 'https://evil.cloudflareaccess.com', aud: 'aud-expected', exp: nowSec + 60 }
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1' },
          { iss: verifier.issuer, aud: ['wrong'], exp: nowSec + 60 }
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1' },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60, nbf: nowSec + 120 }
        )
      ),
    ]) {
      expect(await verifier.verifyRequest(badReq)).toEqual({
        ok: false,
        status: 403,
        error: 'cf_access_invalid',
      })
    }

    // Unknown kid inside minRefreshIntervalMs does NOT refetch; after 30s it rotates to k2.
    jwksKeys = [pubJwk2]
    const k2Jwt = makeJwt(
      { alg: 'RS256', kid: 'k2' },
      { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 300 },
      keys2.privateKey
    )
    expect(await verifier.verifyRequest(mockReq(k2Jwt))).toEqual({
      ok: false,
      status: 403,
      error: 'cf_access_invalid',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    clockMs += 31_000
    expect(await verifier.verifyRequest(mockReq(k2Jwt))).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Expired cache + unreachable JWKS fails closed with 503.
    failFetch = true
    clockMs += 31 * 60_000
    const freshK2 = makeJwt(
      { alg: 'RS256', kid: 'k2' },
      { iss: verifier.issuer, aud: 'aud-expected', exp: Math.floor(clockMs / 1000) + 300 },
      keys2.privateKey
    )
    expect(await verifier.verifyRequest(mockReq(freshK2))).toEqual({
      ok: false,
      status: 503,
      error: 'cf_access_unavailable',
    })
  })

  it('blocks HTTP routes including loopback and guards WS upgrades without burning PTY tickets', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-cf-')))
    tempDirs.push(root)
    activeDb = await openUnifiedDatabase(path.join(root, 'openpi.sqlite'))
    const devices = await RemoteDeviceStore.open(activeDb.db)
    const auth = new RemoteAuth(devices)
    const nowSec = Math.floor(Date.now() / 1000)
    const verifier = createCfAccessVerifier(
      { team: 'myteam', aud: 'aud-app' },
      {
        fetchImpl: async () => new Response(JSON.stringify({ keys: [pubJwk1] }), { status: 200 }),
      }
    )
    const validJwt = makeJwt(
      { alg: 'RS256', kid: 'k1' },
      { iss: verifier.issuer, aud: 'aud-app', exp: nowSec + 300 }
    )
    const ptyWs = new PtyWsServer({
      isControlEnabled: () => true,
      isDeviceActive: (id) => auth.isDeviceActive(id),
      authorizeCwd: async (cwd) => cwd,
      spawnPty: () => {
        throw new Error('stub pty')
      },
    })
    activeServer = await startRemoteServer({
      auth,
      handlers: { health: async () => ({ status: 200, body: { ok: true } }) },
      port: 0,
      host: '127.0.0.1',
      cfAccess: verifier,
      upgrade: (req, sock, head, state) => ptyWs.handleUpgrade(req, sock, head, state),
    })
    const base = `http://127.0.0.1:${activeServer.port}`
    for (const target of ['/', '/api/pair', '/api/health', '/does-not-exist']) {
      const res = await fetch(`${base}${target}`)
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'cf_access_invalid' })
    }
    const { code } = auth.beginPairing()
    const pairOk = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        'cf-access-jwt-assertion': validJwt,
      },
      body: JSON.stringify({ code, name: 'Test' }),
    })
    expect(pairOk.status).toBe(200)
    const { deviceToken } = (await pairOk.json()) as { deviceToken: string }
    const device = await auth.verify(deviceToken)
    expect(device).not.toBeNull()

    // Invalid CF JWT on WS upgrade rejects 403 and leaves the single-use ticket intact.
    const minted = ptyWs.mintTicket(device?.id ?? 1, { cwd: root, cols: 80, rows: 24 })
    const badStatus = await new Promise<string>((resolve) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${activeServer?.port}/api/pty/ws?ticket=${minted.ticket}`
      )
      ws.addEventListener('error', () => resolve('rejected'))
      ws.addEventListener('open', () => {
        ws.close()
        resolve('open')
      })
    })
    expect(badStatus).toBe('rejected')
    // Ticket must still be consumable (verified directly via PtyWsServer internal path using valid CF JWT HTTP upgrade).
    const http = await import('node:http')
    const upgradeStatus = await new Promise<number>((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port: activeServer?.port,
        path: `/api/pty/ws?ticket=${minted.ticket}`,
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          origin: base,
          'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'),
          'sec-websocket-version': '13',
          'cf-access-jwt-assertion': validJwt,
        },
      })
      req.on('upgrade', (_res, sock) => {
        sock.destroy()
        resolve(101)
      })
      req.on('response', (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.end()
    })
    expect(upgradeStatus).toBe(101)
    ptyWs.closeAll()
  })
})
