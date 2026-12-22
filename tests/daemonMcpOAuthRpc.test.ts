import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

function mockLoopback(port = 4321) {
  const closeCallback = vi.fn(async () => undefined)
  oauthMocks.listenForLoopbackSignIn.mockResolvedValue({
    callback: { close: closeCallback },
    redirectUrl: `http://127.0.0.1:${port}/callback`,
  })
  return { closeCallback }
}

describe('daemon async MCP OAuth controller & manager', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.useRealTimers())

  it('returns pending immediately, validates pasted URLs without aborting loopback, passes original redirectUrl, and returns before reloadMcp finishes', async () => {
    const env = await setupMcpOAuthTestEnv()
    try {
      const { closeCallback } = mockLoopback(4321)
      oauthMocks.startMcpSignIn.mockResolvedValueOnce({
        kind: 'redirect',
        authorizationUrl: 'https://auth.example.test/authorize?state=st1',
        // Derived server-specific URL must NOT be passed to completeMcpSignIn.
        redirectUrl: 'http://127.0.0.1:4321/callback/docs',
        state: 'st1',
      })
      oauthMocks.waitForLoopbackSignIn.mockImplementationOnce(
        async (opts: {
          promptForRedirectUrl: (signal: AbortSignal) => Promise<string>
          authorization: { state: string; redirectUrl: string }
          signal: AbortSignal
        }) =>
          responseFromRedirectUrl(await opts.promptForRedirectUrl(opts.signal), opts.authorization)
      )
      let releaseReload: () => void = () => undefined
      env.reloadMcp.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseReload = resolve
          })
      )
      oauthMocks.completeMcpSignIn.mockResolvedValueOnce(undefined)

      const start = await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 1 })
      expect(start.status).toBe(200)
      expect(start.body).toEqual({
        ok: true,
        data: {
          ok: true,
          pending: true,
          authorizationUrl: 'https://auth.example.test/authorize?state=st1',
          redirectUrl: 'http://127.0.0.1:4321/callback/docs',
        },
      })
      expect(env.sentEvents.filter((e) => e.type === 'mcp_oauth_event')).toHaveLength(1)
      expect(env.controller.getPendingEventsForDevice(1)).toHaveLength(1)

      const badUrl = 'http://127.0.0.1:4321/callback/docs?code=leakCode&state=wrongState'
      const badRes = await env.rpc.dispatch(
        'mcp.completeSignIn',
        { name: 'docs', redirectUrl: badUrl },
        { deviceId: 1 }
      )
      expect(badRes.status).toBe(200)
      expect((badRes.body as { data: { ok: boolean; error: string } }).data.ok).toBe(false)
      expect(JSON.stringify(badRes.body)).not.toContain('leakCode')
      expect(closeCallback).not.toHaveBeenCalled()

      const goodUrl = 'http://127.0.0.1:4321/callback/docs?code=goodCode&state=st1'
      const okRes = await env.rpc.dispatch(
        'mcp.completeSignIn',
        { name: 'docs', redirectUrl: goodUrl },
        { deviceId: 1 }
      )
      expect(okRes).toEqual({ status: 200, body: { ok: true, data: { ok: true } } })
      expect(env.controller.getPendingEventsForDevice(1)).toHaveLength(0)

      // Duplicate submit while completing is a safe no-op.
      const dupRes = await env.rpc.dispatch(
        'mcp.completeSignIn',
        { name: 'docs', redirectUrl: goodUrl },
        { deviceId: 1 }
      )
      expect(dupRes).toEqual({ status: 200, body: { ok: true, data: { ok: true } } })

      await vi.waitFor(() => expect(oauthMocks.completeMcpSignIn).toHaveBeenCalledTimes(1))
      expect(oauthMocks.completeMcpSignIn).toHaveBeenCalledWith(
        expect.objectContaining({ redirectUrl: 'http://127.0.0.1:4321/callback' })
      )
      expect(env.audits.join('\n')).not.toContain('goodCode')
      expect(env.audits.join('\n')).not.toContain('leakCode')
      expect(env.audits.join('\n')).not.toContain('st1')

      releaseReload()
      await vi.waitFor(() =>
        expect(
          env.sentEvents.some(
            (e) =>
              e.type === 'mcp_oauth_event' &&
              (e.data as { type: string }).type === 'success' &&
              e.deviceId === 1
          )
        ).toBe(true)
      )
      expect(closeCallback).toHaveBeenCalledTimes(1)
    } finally {
      await env.close()
    }
  })

  it('enforces cross-device conflict/ownership, alias isolation, dropDevice, SSE guard, and per-device/global caps', async () => {
    const env = await setupMcpOAuthTestEnv()
    try {
      mockLoopback(4322)
      env.connected.delete(99)
      expect(
        (await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 99 })).status
      ).toBe(409)

      oauthMocks.startMcpSignIn.mockImplementation(
        async (opts: { signal: AbortSignal; redirectUrl: string }) => {
          if (opts.signal.aborted) throw new McpSignInCancelledError()
          return {
            kind: 'redirect',
            authorizationUrl: 'https://auth.example.test/authorize?state=s2',
            redirectUrl: opts.redirectUrl,
            state: 's2',
          }
        }
      )
      oauthMocks.waitForLoopbackSignIn.mockImplementation(
        (opts: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => reject(new McpSignInCancelledError()))
          })
      )

      expect((await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 1 })).status).toBe(
        200
      )
      // Cross-device conflicts on same server and alias sharing canonicalUrl.
      expect((await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 2 })).status).toBe(
        409
      )
      expect(
        (await env.rpc.dispatch('mcp.signIn', { name: 'docs_alias' }, { deviceId: 2 })).status
      ).toBe(409)
      expect(
        (
          await env.rpc.dispatch(
            'mcp.completeSignIn',
            { name: 'docs', redirectUrl: 'http://127.0.0.1:4322/callback?code=c&state=s2' },
            { deviceId: 2 }
          )
        ).status
      ).toBe(403)
      expect(
        (await env.rpc.dispatch('mcp.cancelSignIn', { name: 'docs' }, { deviceId: 2 })).status
      ).toBe(403)
      expect(
        (await env.rpc.dispatch('mcp.signOut', { name: 'docs' }, { deviceId: 2 })).status
      ).toBe(409)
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
        (await env.rpc.dispatch('mcp.removeServer', { name: 'docs' }, { deviceId: 2 })).status
      ).toBe(409)

      // Disabling alias docs_alias must NOT abort docs sign-in owned by device 1.
      expect(
        (
          await env.rpc.dispatch(
            'mcp.updateServer',
            { name: 'docs_alias', enabled: false },
            { deviceId: 1 }
          )
        ).status
      ).toBe(200)
      expect(env.manager.getInFlightOwnerByServerName('docs')).toBe('1')

      // dropDevice cancels owned sign-ins and clears replay events.
      env.controller.dropDevice(1)
      await vi.waitFor(() =>
        expect(env.manager.getInFlightOwnerByServerName('docs')).toBeUndefined()
      )
      expect(env.controller.getPendingEventsForDevice(1)).toHaveLength(0)

      // Per-device cap (3) and global cap (8) using a fresh non-revoked device (#5).
      env.connected.add(5)
      for (const name of ['s0', 's1', 's2']) {
        const res = await env.rpc.dispatch('mcp.signIn', { name }, { deviceId: 5 })
        expect(res.status).toBe(200)
        expect((res.body as { data: { ok: boolean } }).data.ok).toBe(true)
      }
      expect((await env.rpc.dispatch('mcp.signIn', { name: 's3' }, { deviceId: 5 })).status).toBe(
        409
      )
      for (const name of ['s3', 's4', 's5']) {
        const res = await env.rpc.dispatch('mcp.signIn', { name }, { deviceId: 2 })
        expect(res.status).toBe(200)
        expect((res.body as { data: { ok: boolean } }).data.ok).toBe(true)
      }
      for (const name of ['s6', 's7']) {
        const res = await env.rpc.dispatch('mcp.signIn', { name }, { deviceId: 3 })
        expect(res.status).toBe(200)
        expect((res.body as { data: { ok: boolean } }).data.ok).toBe(true)
      }
      expect((await env.rpc.dispatch('mcp.signIn', { name: 's8' }, { deviceId: 4 })).status).toBe(
        409
      )

      // Startup timeout returns explicit timeout error instead of cancelled.
      env.controller.dropDevice(5)
      await vi.waitFor(() => expect(env.manager.getInFlightOwnerByServerName('s0')).toBeUndefined())
      oauthMocks.startMcpSignIn.mockImplementationOnce(
        (opts: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => reject(new McpSignInCancelledError()))
          })
      )
      const timedOut = await env.manager.startAsyncSignIn(
        's0',
        {
          agentDir: path.join(env.root, 'agent'),
          cwd: null,
          workspaceTrusted: false,
          reloadMcp: env.reloadMcp,
        },
        { ownerId: '1', onEvent: () => undefined, startupTimeoutMs: 20 }
      )
      expect(timedOut).toEqual({
        kind: 'error',
        error: 'Timed out starting MCP OAuth sign-in.',
      })
    } finally {
      await env.close()
    }
  })
})
