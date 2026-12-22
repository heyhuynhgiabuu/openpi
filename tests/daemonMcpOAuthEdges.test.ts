import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMcpOAuthTestEnv } from './mcpOAuthTestEnv'

const oauthMocks = vi.hoisted(() => ({
  listenForLoopbackSignIn: vi.fn(),
  startMcpSignIn: vi.fn(),
  waitForLoopbackSignIn: vi.fn(),
  completeMcpSignIn: vi.fn(),
}))

vi.mock('@earendil-works/pi-mcp/oauth', async () => {
  const actual = await vi.importActual<typeof import('@earendil-works/pi-mcp/oauth')>(
    '@earendil-works/pi-mcp/oauth'
  )
  return {
    ...actual,
    listenForLoopbackSignIn: oauthMocks.listenForLoopbackSignIn,
    startMcpSignIn: oauthMocks.startMcpSignIn,
    waitForLoopbackSignIn: oauthMocks.waitForLoopbackSignIn,
    completeMcpSignIn: oauthMocks.completeMcpSignIn,
  }
})

import { McpSignInCancelledError, responseFromRedirectUrl } from '@earendil-works/pi-mcp/oauth'

function mockLoopback(port = 4330) {
  const closeCallback = vi.fn(async () => undefined)
  oauthMocks.listenForLoopbackSignIn.mockResolvedValue({
    callback: { close: closeCallback },
    redirectUrl: `http://127.0.0.1:${port}/callback`,
  })
  return { closeCallback }
}

describe('daemon async MCP OAuth edge cases', () => {
  beforeEach(() => vi.clearAllMocks())

  it('detaches reloadMcp on authorized, rejects oversized authUrl, and guards mid-start revocation', async () => {
    const env = await setupMcpOAuthTestEnv()
    try {
      const { closeCallback } = mockLoopback(4330)
      let releaseReload: () => void = () => undefined
      env.reloadMcp.mockImplementationOnce(
        () =>
          new Promise<void>((r) => {
            releaseReload = r
          })
      )
      oauthMocks.startMcpSignIn.mockResolvedValueOnce({ kind: 'authorized' })
      const authRes = await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 1 })
      expect(authRes).toEqual({ status: 200, body: { ok: true, data: { ok: true } } })
      expect(closeCallback).toHaveBeenCalledTimes(1)
      // Entry stays held until detached reloadMcp finishes so a follow-up sign-in cannot race onEvent.
      expect(env.manager.getInFlightOwnerByServerName('docs')).toBe('1')
      releaseReload()
      await vi.waitFor(() =>
        expect(
          env.sentEvents.some(
            (e) => e.type === 'mcp_oauth_event' && (e.data as { type: string }).type === 'success'
          )
        ).toBe(true)
      )
      await vi.waitFor(() =>
        expect(env.manager.getInFlightOwnerByServerName('docs')).toBeUndefined()
      )

      oauthMocks.startMcpSignIn.mockResolvedValueOnce({
        kind: 'redirect',
        authorizationUrl: `https://auth.example.test/a?p=${'x'.repeat(8_200)}`,
        redirectUrl: 'http://127.0.0.1:4330/callback',
        state: 'big',
      })
      const bigRes = await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 1 })
      expect((bigRes.body as { data: { ok: boolean; error: string } }).data.error).toContain(
        'oversized'
      )
      expect(env.controller.getPendingEventsForDevice(1)).toHaveLength(0)

      oauthMocks.startMcpSignIn.mockImplementationOnce(async () => {
        env.controller.dropDevice(2)
        return {
          kind: 'redirect',
          authorizationUrl: 'https://auth.example.test/authorize?state=rev',
          redirectUrl: 'http://127.0.0.1:4330/callback',
          state: 'rev',
        }
      })
      const revRes = await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 2 })
      expect(revRes).toEqual({
        status: 200,
        body: { ok: true, data: { ok: false, cancelled: true } },
      })
      expect(env.controller.getPendingEventsForDevice(2)).toHaveLength(0)
    } finally {
      await env.close()
    }
  })

  it('isolates same-name sign-ins across different workspace URLs and replays offline terminal events once', async () => {
    const env = await setupMcpOAuthTestEnv()
    try {
      const wsB = path.join(env.root, 'ws-b')
      fs.mkdirSync(path.join(wsB, '.pi'), { recursive: true })
      fs.writeFileSync(
        path.join(wsB, '.pi', 'mcp.json'),
        JSON.stringify({
          mcpServers: { docs: { type: 'http', url: 'https://wsb.example.test/mcp' } },
        })
      )
      mockLoopback(4335)
      oauthMocks.startMcpSignIn
        .mockResolvedValueOnce({
          kind: 'redirect',
          authorizationUrl: 'https://auth-a.example.test/authorize?state=sa',
          redirectUrl: 'http://127.0.0.1:4335/callback',
          state: 'sa',
        })
        .mockResolvedValueOnce({
          kind: 'redirect',
          authorizationUrl: 'https://auth-b.example.test/authorize?state=sb',
          redirectUrl: 'http://127.0.0.1:4335/callback',
          state: 'sb',
        })
      oauthMocks.waitForLoopbackSignIn.mockImplementation(
        async (opts: {
          promptForRedirectUrl: (signal: AbortSignal) => Promise<string>
          authorization: { state: string; redirectUrl: string }
          signal: AbortSignal
        }) => {
          const onAbort = () => {
            throw new McpSignInCancelledError()
          }
          if (opts.signal.aborted) onAbort()
          return responseFromRedirectUrl(
            await opts.promptForRedirectUrl(opts.signal),
            opts.authorization
          )
        }
      )
      oauthMocks.completeMcpSignIn.mockResolvedValue(undefined)

      expect((await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 1 })).status).toBe(
        200
      )
      const startB = await env.manager.startAsyncSignIn(
        'docs',
        {
          agentDir: path.join(env.root, 'agent'),
          cwd: wsB,
          workspaceTrusted: true,
          reloadMcp: env.reloadMcp,
        },
        { ownerId: '2', onEvent: () => undefined }
      )
      expect(startB.kind).toBe('pending')

      // Device 2 cancels only its own docs sign-in; device 1's docs sign-in remains active.
      // First prove device 2 can submit its own docs redirect without hitting device 1's entry.
      const badB = await env.rpc.dispatch(
        'mcp.completeSignIn',
        { name: 'docs', redirectUrl: 'http://127.0.0.1:4335/callback?code=cb&state=wrong' },
        { deviceId: 2 }
      )
      expect(badB.status).toBe(200)
      expect((badB.body as { data: { ok: boolean } }).data.ok).toBe(false)
      expect(
        (
          await env.rpc.dispatch(
            'mcp.updateServer',
            { name: 'docs', enabled: false },
            { deviceId: 2 }
          )
        ).status
      ).toBe(409)
      expect(
        (await env.rpc.dispatch('mcp.cancelSignIn', { name: 'docs' }, { deviceId: 2 })).status
      ).toBe(200)
      await vi.waitFor(() =>
        expect(
          env.manager.getInFlightOwnerByCanonicalUrl('https://wsb.example.test/mcp')
        ).toBeUndefined()
      )
      expect(env.manager.getInFlightOwnerByCanonicalUrl('https://docs.example.test/mcp')).toBe('1')

      // Device 1 loses SSE before completion; terminal success replays once on reconnect.
      env.connected.delete(1)
      expect(
        (
          await env.rpc.dispatch(
            'mcp.completeSignIn',
            { name: 'docs', redirectUrl: 'http://127.0.0.1:4335/callback?code=c1&state=sa' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(200)
      await vi.waitFor(() =>
        expect(
          env.controller
            .getPendingEventsForDevice(1)
            .some((e) => (e.data as { type: string }).type === 'success')
        ).toBe(true)
      )
      // Consumed once so subsequent refreshes do not ghost-replay.
      expect(env.controller.getPendingEventsForDevice(1)).toHaveLength(0)
    } finally {
      await env.close()
    }
  })
})
