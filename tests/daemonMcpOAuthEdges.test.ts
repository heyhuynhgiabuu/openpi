import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupMcpOAuthTestEnv } from './mcpOAuthTestEnv'

const oauthMocks = vi.hoisted(() => ({
  listenForLoopbackSignIn: vi.fn(),
  startMcpSignIn: vi.fn(),
}))

vi.mock('@earendil-works/pi-mcp/oauth', async () => {
  const actual = await vi.importActual<typeof import('@earendil-works/pi-mcp/oauth')>(
    '@earendil-works/pi-mcp/oauth'
  )
  return {
    ...actual,
    listenForLoopbackSignIn: oauthMocks.listenForLoopbackSignIn,
    startMcpSignIn: oauthMocks.startMcpSignIn,
  }
})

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
})
