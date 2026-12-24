import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import { createCfAccessVerifier } from '../daemon/cfAccess'
import { createLocalPtyBroker } from '../daemon/ptyRegistry'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'

const nodeRequire = createRequire(import.meta.url)
const WebSocket = nodeRequire('ws') as typeof import('ws').default

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pubJwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }

const makeJwt = (iss: string, aud: string, exp: number): string => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url')
  const p = Buffer.from(JSON.stringify({ iss, aud, exp })).toString('base64url')
  const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'ascii'), keys.privateKey).toString(
    'base64url'
  )
  return `${h}.${p}.${s}`
}

const tempDirs: string[] = []
const openDbs: UnifiedDatabase[] = []
const activeServers: RunningRemoteServer[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeServers.length > 0) await activeServers.pop()?.stop()
  while (openDbs.length > 0) await openDbs.pop()?.close()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1d CF Access attach WS', () => {
  it('enforces CF Access and viewer 403 end-to-end on POST /api/pty/ticket {ptyId} and attach WS', async () => {
    const root = makeTempDir('coca-ph-cf-')
    const wsDir = makeTempDir('coca-ph-cf-ws-')
    const db = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    openDbs.push(db)
    const sessionIndex = await SessionIndexStore.open(db.db)
    await sessionIndex.upsertWorkspace(wsDir)
    const devices = await RemoteDeviceStore.open(db.db)
    const auth = new RemoteAuth(devices)
    const broker = createLocalPtyBroker(() => ({
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      onData: () => () => {},
      onExit: () => () => {},
    }))
    const info = await broker.create({ cwd: wsDir, cols: 80, rows: 24 })
    const interactive = createInteractiveDaemonHandles({
      dataDir: root,
      auth,
      sessionIndex,
      getDb: () => db.db,
      isControlEnabled: () => true,
      ptyBroker: broker,
    })
    const verifier = createCfAccessVerifier(
      { team: 'myteam', aud: 'aud-app' },
      {
        fetchImpl: async () => new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 }),
      }
    )
    const jwt = makeJwt(verifier.issuer, 'aud-app', Math.floor(Date.now() / 1000) + 3600)
    const srv = await startRemoteServer({
      auth,
      handlers: { health: async () => ({ status: 200, body: { ok: true } }) },
      ticketRoutes: interactive.ticketRoutes,
      port: 0,
      host: '127.0.0.1',
      cfAccess: verifier,
      upgrade: interactive.handleUpgrade,
    })
    activeServers.push(srv)
    const base = `http://127.0.0.1:${srv.port}`
    const pair = async (name: string, role: 'owner' | 'viewer'): Promise<string> => {
      const { code } = auth.beginPairing()
      const res = await fetch(`${base}/api/pair`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: base,
          'cf-access-jwt-assertion': jwt,
        },
        body: JSON.stringify({ code, name }),
      })
      expect(res.status).toBe(200)
      const tok = ((await res.json()) as { deviceToken: string }).deviceToken
      if (role === 'viewer') {
        const dev = await auth.verify(tok)
        if (!dev) throw new Error('expected paired viewer device')
        expect(await devices.setRole(dev.id, 'viewer')).toBe('ok')
      }
      return tok
    }
    const ownerTok = await pair('Owner', 'owner')
    const viewerTok = await pair('Viewer', 'viewer')
    const postTicket = (tok: string) =>
      fetch(`${base}/api/pty/ticket`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: base,
          authorization: `Bearer ${tok}`,
          'cf-access-jwt-assertion': jwt,
        },
        body: JSON.stringify({ ptyId: info.id }),
      })
    try {
      expect((await postTicket(viewerTok)).status).toBe(403)
      const okRes = await postTicket(ownerTok)
      expect(okRes.status).toBe(200)
      const body = (await okRes.json()) as { ticket: string; ptyId: string; wsPath: string }
      expect(body.ptyId).toBe(info.id)
      expect(body.wsPath).toBe(`/api/v1/pty/${encodeURIComponent(info.id)}/attach`)

      const upgrade = (withJwt: boolean): Promise<number> =>
        new Promise((resolve) => {
          const headers: Record<string, string> = { origin: base }
          if (withJwt) headers['cf-access-jwt-assertion'] = jwt
          const ws = new WebSocket(
            `ws://127.0.0.1:${srv.port}${body.wsPath}?ticket=${body.ticket}`,
            {
              headers,
            }
          )
          ws.once('open', () => (ws.close(), resolve(101)))
          ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
          ws.once('error', () => resolve(0))
        })
      expect(await upgrade(false)).toBe(403)
      expect(await upgrade(true)).toBe(101)
    } finally {
      interactive.closeAll()
      broker.killAll()
    }
  })
})
