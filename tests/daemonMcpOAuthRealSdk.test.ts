import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { createDaemonMcpOAuthController } from '../daemon/rpc/mcpOAuthController'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import { McpOAuthManager } from '../server/services/mcpOAuthManager'
import { McpOAuthStore } from '../server/services/mcpOAuthStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { SessionIndexStore } from '../server/session/sessionIndex'

function makeCipher(): CredentialCipher {
  return {
    isAvailable: async () => true,
    encrypt: async (s) => Buffer.from(s, 'utf-8'),
    decrypt: async (b) => b.toString('utf-8'),
  }
}

function canConnectTcp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

async function startStubOAuthServer() {
  const tokenRequests: Array<Record<string, string>> = []
  let baseUrl = ''
  const server = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/.well-known/oauth-authorization-server')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/authorize`,
          token_endpoint: `${baseUrl}/token`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        })
      )
      return
    }
    if (req.method === 'POST' && url === '/token') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf-8'))
      const record: Record<string, string> = {}
      for (const [key, value] of params.entries()) record[key] = value
      tokenRequests.push(record)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          access_token: 'stub-access-token',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      )
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('expected tcp address')
  baseUrl = `http://127.0.0.1:${addr.port}`
  const close = () =>
    new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  return { baseUrl, tokenRequests, close }
}

describe('daemon async MCP OAuth real SDK loopback integration', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn()
    }
  })

  it('completes real PKCE code exchange via manual redirect paste and closes loopback TCP port on cancel', async () => {
    const stub = await startStubOAuthServer()
    cleanups.push(stub.close)

    const root = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcpoauth-sdk-'))
    )
    const agentDir = path.join(root, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          real_docs: {
            type: 'http',
            url: `${stub.baseUrl}/mcp`,
            oauth: {
              clientId: 'test-client',
              clientRegistration: 'dcr',
              authServerMetadataUrl: `${stub.baseUrl}/.well-known/oauth-authorization-server`,
            },
          },
        },
      })
    )
    const unifiedDb: UnifiedDatabase = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const sessionIndex = await SessionIndexStore.open(unifiedDb.db)
    const store = await McpOAuthStore.open(unifiedDb.db, makeCipher())
    const manager = new McpOAuthManager(store)
    const events: Array<{ deviceId: number; type: string; data: unknown }> = []
    const reloadMcp = vi.fn<() => Promise<void>>(async () => undefined)
    const controller = createDaemonMcpOAuthController({
      agentDir,
      dataDir: root,
      sessionIndex,
      host: { getMcpOAuth: async () => manager, reloadMcp } as unknown as DurableMainHost,
      hub: {
        hasGlobalDeviceClient: () => true,
        sendToDevice: (deviceId, type, data) => events.push({ deviceId, type, data }),
      },
    })
    const rpc = createRpcDispatcher({
      methods: new Map(controller.methods),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })
    cleanups.push(async () => {
      controller.close()
      await manager.close()
      await unifiedDb.close()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })

    // 1. Real startMcpSignIn + real OAuthCallbackServer + manual redirect paste exchange.
    const start1 = await rpc.dispatch('mcp.signIn', { name: 'real_docs' }, { deviceId: 1 })
    expect(start1.status).toBe(200)
    const start1Data = (
      start1.body as {
        data: { ok: boolean; pending: boolean; authorizationUrl: string; redirectUrl: string }
      }
    ).data
    expect(start1Data.ok).toBe(true)
    expect(start1Data.pending).toBe(true)
    const authUrl1 = new URL(start1Data.authorizationUrl)
    const state1 = authUrl1.searchParams.get('state')
    const redirectUri1 = authUrl1.searchParams.get('redirect_uri')
    if (!state1 || !redirectUri1) throw new Error('missing state or redirect_uri')
    const port1 = Number(new URL(redirectUri1).port)
    expect(await canConnectTcp(port1)).toBe(true)

    const pasted = new URL(redirectUri1)
    pasted.searchParams.set('code', 'real-code-1')
    pasted.searchParams.set('state', state1)
    const completeRes = await rpc.dispatch(
      'mcp.completeSignIn',
      { name: 'real_docs', redirectUrl: pasted.href },
      { deviceId: 1 }
    )
    expect(completeRes).toEqual({ status: 200, body: { ok: true, data: { ok: true } } })
    await vi.waitFor(() =>
      expect(
        events.some(
          (e) =>
            e.type === 'mcp_oauth_event' &&
            (e.data as { type: string }).type === 'success' &&
            e.deviceId === 1
        )
      ).toBe(true)
    )
    expect(stub.tokenRequests).toHaveLength(1)
    expect(stub.tokenRequests[0]?.code).toBe('real-code-1')
    expect(stub.tokenRequests[0]?.redirect_uri).toBe(redirectUri1)
    expect(stub.tokenRequests[0]?.code_verifier).toBeTruthy()
    expect(reloadMcp).toHaveBeenCalledTimes(1)
    await vi.waitFor(async () => expect(await canConnectTcp(port1)).toBe(false))
    await vi.waitFor(async () =>
      expect((await manager.listStatuses()).get(`${stub.baseUrl}/mcp`)).toBe('signed_in')
    )

    // 2. Cancel tears down the real loopback TCP listener cleanly.
    const start2 = await rpc.dispatch('mcp.signIn', { name: 'real_docs' }, { deviceId: 1 })
    expect(start2.status).toBe(200)
    const redirectUri2 = (start2.body as { data: { redirectUrl: string } }).data.redirectUrl
    const port2 = Number(new URL(redirectUri2).port)
    expect(await canConnectTcp(port2)).toBe(true)

    const cancelRes = await rpc.dispatch('mcp.cancelSignIn', { name: 'real_docs' }, { deviceId: 1 })
    expect(cancelRes.status).toBe(200)
    await vi.waitFor(async () => expect(await canConnectTcp(port2)).toBe(false))
    expect(
      events.some(
        (e) => e.type === 'mcp_oauth_event' && (e.data as { type: string }).type === 'cancelled'
      )
    ).toBe(true)
  }, 15_000)
})
