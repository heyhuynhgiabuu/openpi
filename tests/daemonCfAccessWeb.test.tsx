// @vitest-environment jsdom
import { cleanup, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebBootstrap } from '../src/components/web/WebBootstrap'
import { createDaemonClient } from '../src/lib/daemon/daemonClient'
import { openDaemonSseStream } from '../src/lib/daemon/sseStream'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Cloudflare Access Web expiry detection', () => {
  it('uses redirect: manual, distinguishes CF expiry from 401/403/503, and stops SSE reconnect', async () => {
    const onUnauthorized = vi.fn()
    const onCfAccessExpired = vi.fn()
    const seenRedirects: Array<RequestRedirect | undefined> = []

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://team.cloudflareaccess.com' },
        })
      })
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        // SAFETY: test double simulates browser opaque-redirect Response fields read by `isCfAccessRedirect`.
        return { type: 'opaqueredirect', status: 0, ok: false } as Response
      })
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        return new Response(JSON.stringify({ error: 'cf_access_invalid' }), { status: 403 })
      })
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        return new Response(JSON.stringify({ error: 'forbidden_origin' }), { status: 403 })
      })
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        return new Response(JSON.stringify({ error: 'cf_access_unavailable' }), { status: 503 })
      })
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        return new Response('<html>Edge Login</html>', { status: 401 })
      })
      .mockImplementationOnce(async (_url, init) => {
        seenRedirects.push(init?.redirect)
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
      })

    const client = createDaemonClient({
      baseUrl: 'https://openpi.example.com',
      getToken: () => 'tok-123',
      onUnauthorized,
      onCfAccessExpired,
      fetchImpl: fetchMock,
    })

    await expect(client.health()).rejects.toThrow(/Cloudflare Access/i)
    await expect(client.health()).rejects.toThrow(/Cloudflare Access/i)
    await expect(client.rpc('sessions.list')).rejects.toThrow(/Cloudflare Access/i)
    expect(onCfAccessExpired).toHaveBeenCalledTimes(3)
    expect(onUnauthorized).not.toHaveBeenCalled()

    await expect(client.rpc('sessions.list')).rejects.toThrow(/forbidden_origin/)
    await expect(client.rpc('sessions.list')).rejects.toThrow(/cf_access_unavailable/)
    await expect(client.rpc('sessions.list')).rejects.toThrow(/HTTP 401/)
    expect(onCfAccessExpired).toHaveBeenCalledTimes(3)
    expect(onUnauthorized).not.toHaveBeenCalled()

    await expect(client.rpc('sessions.list')).rejects.toThrow(/Unauthorized/)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(seenRedirects.every((mode) => mode === 'manual')).toBe(true)

    // SSE stream stops retrying when CF Access expires.
    const sseStatuses: string[] = []
    const sseFetch = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ error: 'cf_access_invalid' }), { status: 403 })
    })
    const sseExpired = vi.fn()
    const stop = openDaemonSseStream({
      url: 'https://openpi.example.com/api/events',
      getToken: () => 'tok-123',
      onFrame: () => undefined,
      onStatus: (s) => sseStatuses.push(s),
      onCfAccessExpired: sseExpired,
      fetchImpl: sseFetch,
      initialBackoffMs: 10,
      maxBackoffMs: 20,
    })
    await vi.waitFor(() => expect(sseExpired).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(sseFetch).toHaveBeenCalledTimes(1)
    expect(sseStatuses.at(-1)).toBe('closed')
    stop()
  })

  it('keeps localStorage deviceToken and renders Reload action on CF expiry during boot', async () => {
    localStorage.setItem('openpi:web:deviceToken', 'keep-this-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ error: 'cf_access_invalid' }), { status: 403 })
      )
    )
    const { unmount } = render(() => <WebBootstrap />)
    try {
      await screen.findByText(/Cloudflare Access session expired/i)
      expect(screen.getByRole('button', { name: 'Reload to sign in' })).toBeTruthy()
      expect(localStorage.getItem('openpi:web:deviceToken')).toBe('keep-this-token')
    } finally {
      unmount()
    }
  })

  it('preserves localStorage deviceToken on boot-time HTML 401 from an edge proxy', async () => {
    localStorage.setItem('openpi:web:deviceToken', 'keep-on-html-401')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>Edge Auth Required</html>', { status: 401 }))
    )
    const { unmount } = render(() => <WebBootstrap />)
    try {
      await screen.findByText(/Unable to connect to OpenPi Daemon/i)
      expect(localStorage.getItem('openpi:web:deviceToken')).toBe('keep-on-html-401')
    } finally {
      unmount()
    }
  })
})
