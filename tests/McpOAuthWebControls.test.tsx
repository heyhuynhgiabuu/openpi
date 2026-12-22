import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpOAuthControls } from '../src/components/customizations/McpOAuthControls'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import type { McpOAuthEvent, McpServerStatus } from '../src/lib/ipc'

const docsServer: McpServerStatus = {
  name: 'docs',
  scope: 'global',
  transport: 'http',
  exposure: 'codemode',
  enabled: true,
  blockedByTrust: false,
  origin: 'https://docs.example.test',
  oauthStatus: 'sign_in_required',
}

const originalOpenpi = (window as unknown as { openpi?: unknown }).openpi
const originalOpen = window.open

afterEach(() => {
  cleanup()
  ;(window as unknown as { openpi?: unknown }).openpi = originalOpenpi
  window.open = originalOpen
})

describe('McpOAuthControls + McpOAuthPastePanel (Web async flow)', () => {
  it('opens safe URL, keeps panel open on mistyped redirect, clears on valid submit, and handles SSE terminal events', async () => {
    const openSpy = vi.fn(() => null)
    window.open = openSpy
    const listeners = new Set<(event: McpOAuthEvent) => void>()
    const signInMcpServer = vi.fn(async () => ({
      ok: true as const,
      pending: true as const,
      authorizationUrl: 'https://auth.example.test/authorize?state=s1',
      redirectUrl: 'http://127.0.0.1:4321/callback',
    }))
    const completeMcpSignIn = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Wrong state parameter' })
      .mockResolvedValueOnce({ ok: true })
    const cancelMcpSignIn = vi.fn(async () => ({ ok: true as const }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      signInMcpServer,
      completeMcpSignIn,
      cancelMcpSignIn,
      signOutMcpServer: vi.fn(async () => ({ ok: true as const })),
      onMcpOAuthEvent: (cb: (event: McpOAuthEvent) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }

    const onError = vi.fn()
    const onChanged = vi.fn()
    const { getByRole, getByLabelText } = render(() => (
      <McpOAuthControls server={docsServer} onChanged={onChanged} onError={onError} />
    ))

    await fireEvent.click(getByRole('button', { name: 'Sign in' }))
    await vi.waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        'https://auth.example.test/authorize?state=s1',
        '_blank',
        'noopener,noreferrer'
      )
    )
    const authLink = getByRole('link', { name: 'Open authorization page' }) as HTMLAnchorElement
    expect(authLink.href).toBe('https://auth.example.test/authorize?state=s1')
    expect(authLink.rel).toBe('noopener noreferrer')

    const input = getByLabelText('Redirect URL for docs') as HTMLInputElement
    await fireEvent.input(input, { target: { value: 'http://127.0.0.1:4321/cb?bad=1' } })
    await fireEvent.click(getByRole('button', { name: 'Complete sign-in' }))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('Wrong state parameter'))
    expect(input.value).toBe('http://127.0.0.1:4321/cb?bad=1')

    await fireEvent.input(input, {
      target: { value: 'http://127.0.0.1:4321/callback?code=c1&state=s1' },
    })
    await fireEvent.click(getByRole('button', { name: 'Complete sign-in' }))
    await vi.waitFor(() =>
      expect(completeMcpSignIn).toHaveBeenLastCalledWith({
        name: 'docs',
        redirectUrl: 'http://127.0.0.1:4321/callback?code=c1&state=s1',
      })
    )
    await vi.waitFor(() => expect(input.value).toBe(''))

    for (const cb of listeners) cb({ type: 'success', serverName: 'docs' })
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(screen.queryByLabelText('Redirect URL for docs')).toBeNull()
  })

  it('replays pending auth from WebTabState on late subscribe and surfaces cancel errors', async () => {
    const state = createWebTabState({} as DaemonClient)
    state.handleGlobalFrame({
      event: 'mcp_oauth_event',
      data: {
        type: 'auth',
        serverName: 'docs',
        authorizationUrl: 'https://auth.example.test/authorize?state=replayed',
      },
    })
    // Unsafe URL frame must be ignored by Zod schema.
    state.handleGlobalFrame({
      event: 'mcp_oauth_event',
      data: {
        type: 'auth',
        serverName: 'evil',
        authorizationUrl: 'javascript:alert(1)',
      },
    })

    const cancelMcpSignIn = vi.fn(async () => ({
      ok: false as const,
      error: 'Sign-in belongs to another device.',
    }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      signInMcpServer: vi.fn(),
      cancelMcpSignIn,
      signOutMcpServer: vi.fn(),
      onMcpOAuthEvent: (cb: (event: McpOAuthEvent) => void) => state.mcpOAuthEvents.subscribe(cb),
    }

    const onError = vi.fn()
    const { getByRole } = render(() => <McpOAuthControls server={docsServer} onError={onError} />)

    await vi.waitFor(() => expect(screen.getByLabelText('Redirect URL for docs')).toBeTruthy())
    expect(screen.queryByLabelText('Redirect URL for evil')).toBeNull()

    await fireEvent.click(getByRole('button', { name: 'Cancel sign-in' }))
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith('Sign-in belongs to another device.')
    )
    // Panel remains open because cancel was rejected.
    expect(screen.getByLabelText('Redirect URL for docs')).toBeTruthy()
    // SSE reconnecting clears cached replay so stale auth frames don't reopen on remount.
    state.handleSseStatus('reconnecting')
    const replayed: McpOAuthEvent[] = []
    const unsub = state.mcpOAuthEvents.subscribe((event) => replayed.push(event))
    await Promise.resolve()
    expect(replayed).toHaveLength(0)
    unsub()
    state.dispose()
  })

  it('does not resurrect pendingAuth or call window.open if terminal SSE arrives before signInMcpServer resolves', async () => {
    const openSpy = vi.fn(() => null)
    window.open = openSpy
    const listeners = new Set<(event: McpOAuthEvent) => void>()
    let resolveStart: (value: {
      ok: true
      pending: true
      authorizationUrl: string
      redirectUrl: string
    }) => void = () => undefined
    const signInMcpServer = vi.fn(
      () =>
        new Promise<{
          ok: true
          pending: true
          authorizationUrl: string
          redirectUrl: string
        }>((resolve) => {
          resolveStart = resolve
        })
    )
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      signInMcpServer,
      cancelMcpSignIn: vi.fn(async () => ({ ok: true as const })),
      signOutMcpServer: vi.fn(async () => ({ ok: true as const })),
      onMcpOAuthEvent: (cb: (event: McpOAuthEvent) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }

    const onChanged = vi.fn()
    const { getByRole } = render(() => (
      <McpOAuthControls server={docsServer} onChanged={onChanged} />
    ))
    await fireEvent.click(getByRole('button', { name: 'Sign in' }))
    expect(listeners.size).toBe(1)
    for (const cb of listeners) cb({ type: 'error', serverName: 'docs', message: 'boom' })
    flush()
    resolveStart({
      ok: true,
      pending: true,
      authorizationUrl: 'https://auth.example.test/authorize?state=late',
      redirectUrl: 'http://127.0.0.1:4321/callback',
    })
    await Promise.resolve()
    await Promise.resolve()
    flush()
    expect(openSpy).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Redirect URL for docs')).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
  })
})
