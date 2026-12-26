// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebBootstrap } from '../src/components/web/WebBootstrap'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'

vi.mock('../src/App', () => ({ default: () => <div data-testid="mock-app">App</div> }))
vi.mock('../src/lib/daemon/webOpenPiAdapter', () => ({
  createWebOpenPiAdapter: (opts: {
    client: {
      capabilities: () => Promise<{
        deviceRole?: 'owner' | 'operator' | 'viewer'
        deviceExpiresAt?: string | null
        controlEnabled: boolean
      }>
    }
  }) => ({
    api: {},
    dispose: vi.fn(),
    bootstrap: async () => {
      const caps = await opts.client.capabilities()
      setRuntimeCapabilities({
        isWebMode: true,
        controlEnabled: caps.controlEnabled,
        deviceRole: caps.deviceRole ?? 'owner',
        deviceExpiresAt: caps.deviceExpiresAt ?? null,
      })
    },
  }),
}))

const origFetch = globalThis.fetch

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  resetRuntimeCapabilities()
  globalThis.fetch = origFetch
  vi.restoreAllMocks()
})

describe('WebBootstrap #viewer= invite flow & owner self-click safety', () => {
  it('strips #viewer= hash, refuses redeem when owner token is valid, and shows dismissible notice', async () => {
    localStorage.setItem('coca:web:deviceToken', 'owner-tok-1')
    window.history.replaceState(null, '', '/#viewer=invite-secret-token-12345')

    const seenUrls: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.endsWith('/api/health'))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      if (url.endsWith('/api/capabilities')) {
        return new Response(
          JSON.stringify({ controlEnabled: true, hasActiveSession: false, deviceRole: 'owner' }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 })
    }) as unknown as typeof fetch

    render(() => <WebBootstrap />)
    await waitFor(() => expect(screen.getByTestId('mock-app')).toBeTruthy())

    expect(window.location.hash).toBe('')
    expect(seenUrls.some((u) => u.includes('/api/viewer/redeem'))).toBe(false)
    expect(localStorage.getItem('coca:web:deviceToken')).toBe('owner-tok-1')
    expect(sessionStorage.getItem('coca:web:viewerToken')).toBeNull()
    expect(screen.getByText(/viewer link was not redeemed/i)).toBeTruthy()
  })

  it('redeems #viewer= into sessionStorage (not localStorage) when no valid owner token exists', async () => {
    window.history.replaceState(null, '', '/#viewer=invite-secret-token-99999')

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/viewer/redeem')) {
        return new Response(
          JSON.stringify({
            deviceToken: 'viewer-tok-1',
            deviceName: 'Teammate',
            role: 'viewer',
            expiresAt: '2026-12-26T12:00:00.000Z',
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('/api/health'))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      if (url.endsWith('/api/capabilities')) {
        return new Response(
          JSON.stringify({
            controlEnabled: true,
            hasActiveSession: false,
            deviceRole: 'viewer',
            deviceExpiresAt: '2026-12-26T12:00:00.000Z',
          }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 })
    }) as unknown as typeof fetch

    render(() => <WebBootstrap />)
    await waitFor(() => expect(screen.getByTestId('mock-app')).toBeTruthy())

    expect(window.location.hash).toBe('')
    expect(localStorage.getItem('coca:web:deviceToken')).toBeNull()
    expect(sessionStorage.getItem('coca:web:viewerToken')).toBe('viewer-tok-1')
    expect(screen.getByText(/Read-only viewer session/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Leave view' })).toBeTruthy()
  })

  it('clears a stale owner token on 401 without aborting connect() and boots the redeemed viewer session', async () => {
    localStorage.setItem('coca:web:deviceToken', 'stale-revoked-owner-tok')
    window.history.replaceState(null, '', '/#viewer=invite-after-stale-owner')

    const seenUrls: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      seenUrls.push(url)
      const authHeader = new Headers(init?.headers).get('authorization')
      if (url.endsWith('/api/health')) {
        if (authHeader === 'Bearer stale-revoked-owner-tok') {
          return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.endsWith('/api/viewer/redeem')) {
        return new Response(
          JSON.stringify({
            deviceToken: 'viewer-tok-after-stale',
            deviceName: 'Guest',
            role: 'viewer',
            expiresAt: '2026-12-26T12:00:00.000Z',
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('/api/capabilities')) {
        return new Response(
          JSON.stringify({
            controlEnabled: true,
            hasActiveSession: false,
            deviceRole: 'viewer',
            deviceExpiresAt: '2026-12-26T12:00:00.000Z',
          }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 })
    }) as unknown as typeof fetch

    render(() => <WebBootstrap />)
    await waitFor(() => expect(screen.getByTestId('mock-app')).toBeTruthy())

    expect(localStorage.getItem('coca:web:deviceToken')).toBeNull()
    expect(sessionStorage.getItem('coca:web:viewerToken')).toBe('viewer-tok-after-stale')
    expect(seenUrls.some((u) => u.includes('/api/rpc/push.presence'))).toBe(false)
    expect(screen.getByText(/Read-only viewer session/i)).toBeTruthy()
  })

  it('preserves pending viewer invite across 429 Retry and CF Access reload', async () => {
    window.history.replaceState(null, '', '/#viewer=invite-retry-token-777')
    let redeemCalls = 0
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/viewer/redeem')) {
        redeemCalls += 1
        if (redeemCalls === 1) {
          return new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 })
        }
        if (redeemCalls === 2) {
          return new Response(JSON.stringify({ error: 'cf_access_invalid' }), { status: 403 })
        }
        return new Response(
          JSON.stringify({
            deviceToken: 'viewer-tok-retried',
            deviceName: 'Guest',
            role: 'viewer',
            expiresAt: '2026-12-26T12:00:00.000Z',
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('/api/health'))
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      if (url.endsWith('/api/capabilities')) {
        return new Response(
          JSON.stringify({ controlEnabled: true, hasActiveSession: false, deviceRole: 'viewer' }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 })
    }) as unknown as typeof fetch

    const view = render(() => <WebBootstrap />)
    const retryBtn = await screen.findByRole('button', { name: 'Retry' })
    expect(sessionStorage.getItem('coca:web:pendingViewerInvite')).toBe('invite-retry-token-777')

    // Second attempt hits CF Access expired -> still keeps pending invite across full reload.
    fireEvent.click(retryBtn)
    await screen.findByRole('button', { name: 'Reload to sign in' })
    expect(sessionStorage.getItem('coca:web:pendingViewerInvite')).toBe('invite-retry-token-777')
    view.unmount()

    // Simulate reload after CF Access login (hash is already stripped, invite restored from sessionStorage).
    render(() => <WebBootstrap />)
    await waitFor(() => expect(screen.getByTestId('mock-app')).toBeTruthy())
    expect(sessionStorage.getItem('coca:web:pendingViewerInvite')).toBeNull()
    expect(sessionStorage.getItem('coca:web:viewerToken')).toBe('viewer-tok-retried')
  })
})
