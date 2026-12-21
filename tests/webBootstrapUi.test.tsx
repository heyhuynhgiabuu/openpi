import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchSettings } from '../src/components/customizations/settingsSearchIndex'
import { WebBootstrap } from '../src/components/web/WebBootstrap'
import { WebPairingGate } from '../src/components/web/WebPairingGate'
import { WebWorkspacePickerModal } from '../src/components/web/WebWorkspacePickerModal'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  registerWebUnpairHandler,
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { SseParser } from '../src/lib/daemon/sseStream'
import { ACTIVE_SESSION_STORAGE_KEY } from '../src/lib/daemon/webOpenPiState'

afterEach(() => {
  resetRuntimeCapabilities()
  registerWebUnpairHandler(null)
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

function makeStubClient(overrides: Partial<DaemonClient> = {}): DaemonClient {
  return {
    baseUrl: 'http://127.0.0.1:8788',
    pair: vi.fn(async () => ({ deviceToken: 'tok-ok', deviceName: 'Test' })),
    health: vi.fn(async () => ({ ok: true })),
    capabilities: vi.fn(async () => ({
      controlEnabled: true,
      hasActiveSession: false,
      multiSession: true,
    })),
    rpc: vi.fn(async () => []) as DaemonClient['rpc'],
    openGlobalEvents: vi.fn(() => vi.fn()),
    openConversationEvents: vi.fn(() => vi.fn()),
    ...overrides,
  }
}

describe('Web settings search, pairing errors, retry card, and modal focus', () => {
  it('filters remote and update entries from searchSettings in Web mode', () => {
    expect(searchSettings('remote').some((group) => group.tab === 'remote')).toBe(true)
    expect(
      searchSettings('update').some((group) =>
        group.items.some((item) => item.sectionId === 'updates')
      )
    ).toBe(true)

    setRuntimeCapabilities({
      isWebMode: true,
      canManageRemoteHost: false,
      canUpdateApp: false,
    })
    flush()
    expect(searchSettings('remote').some((group) => group.tab === 'remote')).toBe(false)
    expect(searchSettings('proxy').some((group) => group.tab === 'remote')).toBe(false)
    expect(
      searchSettings('update').some((group) =>
        group.items.some((item) => item.sectionId === 'updates')
      )
    ).toBe(false)
  })

  it('shows origin/host guidance instead of invalid code for forbidden_origin', async () => {
    const client = makeStubClient({
      pair: vi.fn(async () => {
        throw new DaemonRpcError(403, 'forbidden_origin', 'Origin rejected')
      }),
    })
    const view = render(() => <WebPairingGate client={client} onPaired={vi.fn()} />)
    await fireEvent.input(view.getByPlaceholderText('000000'), { target: { value: '123456' } })
    await fireEvent.click(view.getByRole('button', { name: 'Pair device' }))

    await waitFor(() => expect(view.getByRole('alert').textContent).toMatch(/--allowed-origin/))
    expect(view.getByRole('alert').textContent).not.toMatch(/Invalid or expired pairing code/)
  })

  it('keeps the token and shows Retry on non-401 boot errors, clearing both storages on sign out', async () => {
    localStorage.setItem('openpi:web:deviceToken', 'persisted-tok')
    sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, 'durable://7')

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Daemon unreachable'))

    const view = render(() => <WebBootstrap />)
    await waitFor(() => expect(view.getByText('Unable to connect to OpenPi Daemon')).toBeTruthy())
    expect(localStorage.getItem('openpi:web:deviceToken')).toBe('persisted-tok')

    await fireEvent.click(view.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() =>
      expect(view.getByRole('button', { name: 'Sign out / use another code' })).toBeTruthy()
    )

    await fireEvent.click(view.getByRole('button', { name: 'Sign out / use another code' }))
    await waitFor(() => expect(view.getByText('Connect to OpenPi Daemon')).toBeTruthy())
    expect(localStorage.getItem('openpi:web:deviceToken')).toBeNull()
    expect(sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)).toBeNull()
  })

  it('moves focus into WebWorkspacePickerModal, traps Tab, and restores trigger focus on close', async () => {
    const trigger = document.createElement('button')
    trigger.textContent = 'Open'
    document.body.appendChild(trigger)
    trigger.focus()

    const client = makeStubClient({
      rpc: vi.fn(async (_method, _params, schema) => {
        const list = [{ path: '/repo', displayName: 'repo', lastOpenedAt: null, sessionCount: 1 }]
        return schema ? schema.parse(list) : list
      }) as DaemonClient['rpc'],
    })
    const onClose = vi.fn()
    const view = render(() => (
      <WebWorkspacePickerModal open={true} client={client} onSelect={vi.fn()} onClose={onClose} />
    ))

    await waitFor(() => expect(view.getByText('/repo')).toBeTruthy())
    const closeBtn = view.getByRole('button', { name: 'Close workspace picker' })
    const itemBtn = view.getByRole('button', { name: /\/repo/ })

    expect(document.activeElement).toBe(view.getByRole('dialog'))
    itemBtn.focus()
    fireEvent.keyDown(window, { key: 'Tab' })
    expect(document.activeElement).toBe(closeBtn)

    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(itemBtn)

    view.unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('handles CRLF split across chunk boundaries in SseParser', () => {
    const parser = new SseParser()
    expect(parser.push('event: ping\r')).toEqual([])
    expect(parser.push('\ndata: {"ok":true}\r\n\r\n')).toEqual([
      { event: 'ping', data: { ok: true } },
    ])
  })
})
