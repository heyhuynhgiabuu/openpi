import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCfAccessVerifier } from '../daemon/cfAccess'
import { PtyWsServer } from '../daemon/ptyWs'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

const keys1 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pubJwk1 = {
  ...keys1.publicKey.export({ format: 'jwk' }),
  kid: 'k1',
  alg: 'RS256',
  use: 'sig',
}

function makeJwt(issuer: string, aud: string, exp: number): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url')
  const p = Buffer.from(JSON.stringify({ iss: issuer, aud, exp })).toString('base64url')
  const sig = sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'ascii'), keys1.privateKey).toString(
    'base64url'
  )
  return `${h}.${p}.${sig}`
}

function rawUpgradeStatus(
  port: number,
  reqPath: string,
  origin: string,
  jwt?: string
): Promise<number> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      origin,
      'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'),
      'sec-websocket-version': '13',
    }
    if (jwt) headers['cf-access-jwt-assertion'] = jwt
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, headers })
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

describe('daemon/cfAccess HTTP & WS server enforcement', () => {
  it('blocks all HTTP routes including loopback and returns exact 403/503 on WS without burning PTY tickets', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-cfsrv-')))
    tempDirs.push(root)
    activeDb = await openUnifiedDatabase(path.join(root, 'openpi.sqlite'))
    const devices = await RemoteDeviceStore.open(activeDb.db)
    const auth = new RemoteAuth(devices)
    const nowSec = Math.floor(Date.now() / 1000)
    let jwksDown = false
    let clockMs = Date.now()
    const verifier = createCfAccessVerifier(
      { team: 'myteam', aud: 'aud-app' },
      {
        now: () => clockMs,
        fetchImpl: async () => {
          if (jwksDown) throw new Error('offline')
          return new Response(JSON.stringify({ keys: [pubJwk1] }), { status: 200 })
        },
      }
    )
    const validJwt = makeJwt(verifier.issuer, 'aud-app', nowSec + 3600)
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
    const port = activeServer.port
    const base = `http://127.0.0.1:${port}`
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
    // SAFETY: `/api/pair` contract returns `{ deviceToken: string }` on 200.
    const { deviceToken } = (await pairOk.json()) as { deviceToken: string }
    const device = await auth.verify(deviceToken)
    expect(device).not.toBeNull()

    const minted = ptyWs.mintTicket(device?.id ?? 1, { cwd: root, cols: 80, rows: 24 })
    expect(await rawUpgradeStatus(port, `/api/pty/ws?ticket=${minted.ticket}`, base)).toBe(403)
    expect(
      await rawUpgradeStatus(port, `/api/pty/ws?ticket=${minted.ticket}`, base, validJwt)
    ).toBe(101)

    // Expired cache + unreachable JWKS answers 503 on both HTTP and WS upgrades.
    jwksDown = true
    clockMs += 31 * 60_000
    const freshJwt = makeJwt(verifier.issuer, 'aud-app', Math.floor(clockMs / 1000) + 300)
    const http503 = await fetch(`${base}/api/health`, {
      headers: { 'cf-access-jwt-assertion': freshJwt },
    })
    expect(http503.status).toBe(503)
    expect(await http503.json()).toEqual({ error: 'cf_access_unavailable' })
    expect(
      await rawUpgradeStatus(port, `/api/pty/ws?ticket=${minted.ticket}`, base, freshJwt)
    ).toBe(503)
    ptyWs.closeAll()
  })
})
