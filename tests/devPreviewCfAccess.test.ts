import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import http from 'node:http'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDevPreviewProxy } from '../daemon/devPreviewProxy'
import { DevPreviewStore } from '../daemon/devPreviewStore'
import { runMigrations } from '../server/session/sessionMigration'
import { sendRaw } from './daemonRpcHarness'

const origFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = origFetch
  vi.restoreAllMocks()
})

function signJwt(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid: string,
  payload: Record<string, unknown>
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${body}`, 'ascii'), privateKey)
  return `${header}.${body}.${sig.toString('base64url')}`
}

describe('DevPreviewProxy dedicated Cloudflare Access AUD enforcement', () => {
  it('rejects missing or main-Coca AUD JWTs and accepts dedicated previewCfAccessAud JWTs', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 })
    ) as unknown as typeof fetch

    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('preview-ok')
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address()
    const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0

    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const store = new DevPreviewStore(db)
    await store.upsert({ slug: 'app', port: upstreamPort, label: 'App' })

    const proxy = await startDevPreviewProxy({
      port: 0,
      baseDomain: 'hbuu.tech',
      store,
      getBlockedPorts: () => new Set(),
      cfAccess: { team: 'myteam.cloudflareaccess.com', aud: 'aud-preview-only' },
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const wrongAudJwt = signJwt(privateKey, 'k1', {
      iss: 'https://myteam.cloudflareaccess.com',
      aud: ['aud-coca-main'],
      exp: nowSec + 300,
    })
    const previewAudJwt = signJwt(privateKey, 'k1', {
      iss: 'https://myteam.cloudflareaccess.com',
      aud: ['aud-preview-only'],
      exp: nowSec + 300,
    })

    try {
      const noJwt = await sendRaw(proxy.port, 'GET', '/', { host: 'p-app.hbuu.tech' })
      expect(noJwt.status).toBe(403)

      const wrongAud = await sendRaw(proxy.port, 'GET', '/', {
        host: 'p-app.hbuu.tech',
        'cf-access-jwt-assertion': wrongAudJwt,
      })
      expect(wrongAud.status).toBe(403)

      const okRes = await sendRaw(proxy.port, 'GET', '/', {
        host: 'p-app.hbuu.tech',
        'cf-access-jwt-assertion': previewAudJwt,
      })
      expect(okRes.status).toBe(200)
      expect(okRes.text).toBe('preview-ok')
    } finally {
      await proxy.stop()
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve())
        upstream.closeAllConnections()
      })
      await db.close()
    }
  })
})
