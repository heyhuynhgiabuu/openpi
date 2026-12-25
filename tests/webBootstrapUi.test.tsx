import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionsPane } from '../src/components/customizations/PermissionsPane'
import { searchSettings } from '../src/components/customizations/settingsSearchIndex'
import { WebBootstrap } from '../src/components/web/WebBootstrap'
import { WebPairingGate } from '../src/components/web/WebPairingGate'
import { WebWorkspacePickerModal } from '../src/components/web/WebWorkspacePickerModal'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  registerWebUnpairHandler,
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { SseParser, type SseFrame } from '../src/lib/daemon/sseStream'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'
import { ACTIVE_SESSION_STORAGE_KEY } from '../src/lib/daemon/webOpenPiState'

afterEach(() => {
  resetRuntimeCapabilities()
  registerWebUnpairHandler(null)
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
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
    openEventsStream: vi.fn(() => vi.fn()),
    openGlobalEvents: vi.fn(() => vi.fn()),
    openConversationEvents: vi.fn(() => vi.fn()),
    openFileSession: vi.fn(async () => 1800),
    closeFileSession: vi.fn(async () => undefined),
    ...STUB_DAEMON_TICKET_METHODS,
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
      canManageDevices: true,
      canUpdateApp: false,
    })
    flush()
    expect(searchSettings('remote').some((group) => group.tab === 'remote')).toBe(true)
    expect(searchSettings('proxy').some((group) => group.tab === 'remote')).toBe(false)
    setRuntimeCapabilities({ canManageDevices: false })
    flush()
    expect(searchSettings('remote').some((group) => group.tab === 'remote')).toBe(false)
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
    localStorage.setItem('coca:web:deviceToken', 'persisted-tok')
    sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, 'durable://7')

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Daemon unreachable'))

    const view = render(() => <WebBootstrap />)
    await waitFor(() => expect(view.getByText('Unable to connect to Coca Daemon')).toBeTruthy())
    expect(localStorage.getItem('coca:web:deviceToken')).toBe('persisted-tok')

    await fireEvent.click(view.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() =>
      expect(view.getByRole('button', { name: 'Sign out / use another code' })).toBeTruthy()
    )

    await fireEvent.click(view.getByRole('button', { name: 'Sign out / use another code' }))
    await waitFor(() => expect(view.getByText('Connect to Coca Daemon')).toBeTruthy())
    expect(localStorage.getItem('coca:web:deviceToken')).toBeNull()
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

  it('replays pending extension_ui_request frames until dismissed', async () => {
    const holder: { emit: (frame: SseFrame) => void } = { emit: () => undefined }
    const client = makeStubClient({
      openEventsStream: vi.fn(({ onFrame }) => {
        holder.emit = onFrame
        return vi.fn()
      }),
    })
    const adapter = createWebOpenPiAdapter({
      client,
      requestWorkspacePick: async () => ({ cancelled: true }),
    })
    adapter.start()
    const req = { id: 'gate:42', method: 'confirm' as const, title: 'Allow write?' }
    holder.emit({ event: 'extension_ui_request', data: req })

    const seen: unknown[] = []
    adapter.api.onExtensionUiRequest((item) => seen.push(item))
    await Promise.resolve()
    expect(seen).toEqual([req])

    holder.emit({ event: 'extension_ui_dismissed', data: { id: 'gate:42' } })
    const afterDismiss: unknown[] = []
    adapter.api.onExtensionUiRequest((item) => afterDismiss.push(item))
    await Promise.resolve()
    expect(afterDismiss).toEqual([])
    adapter.dispose()
  })

  it('opens saved durable ID directly on reload and falls back to list only on 404/403', async () => {
    sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, 'durable://99')
    const makeReady = (id: number) => ({
      runtime: 'durable' as const,
      sessionId: `durable-${id}`,
      sessionFile: `durable://${id}`,
      cwd: '/repo',
      rootCwd: '/repo',
      model: null,
      thinkingLevel: 'medium',
      sessionName: `Session ${id}`,
    })
    let missing99 = false
    const rpc = vi.fn(async (method: string, params: Record<string, unknown> = {}, schema) => {
      let result: unknown = []
      if (method === 'sessions.openMeta') {
        if (params.conversationId === 99 && missing99) {
          throw new DaemonRpcError(404, 'not_found', 'Missing')
        }
        result = makeReady(Number(params.conversationId))
      } else if (method === 'sessions.list') {
        result = [
          {
            path: 'durable://1',
            id: 'durable-1',
            cwd: '/repo',
            workspacePath: '/repo',
            workspaceName: 'repo',
            title: 'Other',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
            messageCount: 1,
            firstMessage: 'hi',
            parentSessionPath: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost: 0,
            entryCount: 1,
            branchCount: 1,
            lastModel: '',
            active: true,
          },
        ]
      }
      return schema ? schema.parse(result) : result
    }) as DaemonClient['rpc']
    const adapter1 = createWebOpenPiAdapter({
      client: makeStubClient({ rpc }),
      requestWorkspacePick: async () => ({ cancelled: true }),
    })
    await adapter1.bootstrap()
    expect(sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)).toBe('durable://99')
    expect(rpc).toHaveBeenCalledWith(
      'sessions.openMeta',
      { conversationId: 99, requireActive: true },
      expect.anything()
    )
    expect(rpc).not.toHaveBeenCalledWith('sessions.list', expect.anything(), expect.anything())
    adapter1.dispose()

    missing99 = true
    const adapter2 = createWebOpenPiAdapter({
      client: makeStubClient({ rpc }),
      requestWorkspacePick: async () => ({ cancelled: true }),
    })
    await adapter2.bootstrap()
    expect(sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)).toBe('durable://1')
    adapter2.dispose()
  })

  it('shows typed policy switches and search entries in Web mode without calling generic getPref', async () => {
    setRuntimeCapabilities({
      isWebMode: true,
      controlEnabled: true,
      canManageRemoteHost: false,
      canUpdateApp: false,
    })
    flush()
    expect(
      searchSettings('egress').some((group) =>
        group.items.some((item) => item.id.startsWith('policy-'))
      )
    ).toBe(true)
    const getPref = vi.fn(async () => null)
    const getPolicyPreferences = vi.fn(async () => ({
      preApplyReview: false,
      sandboxNetworkEgress: true,
      sandboxStrictHomeReads: false,
    }))
    vi.stubGlobal('openpi', {
      getPref,
      setPref: vi.fn(async () => undefined),
      getPolicyPreferences,
      setPolicyPreference: vi.fn(async () => ({
        preApplyReview: false,
        sandboxNetworkEgress: true,
        sandboxStrictHomeReads: false,
      })),
      getPermissionSettings: vi.fn(async () => ({
        localMode: 'scoped',
        remoteMode: 'scoped',
        rules: [],
      })),
    })
    const pane = render(() => <PermissionsPane highlightedSectionId={null} onError={vi.fn()} />)
    await waitFor(() => expect(pane.getByText('This computer')).toBeTruthy())
    expect(pane.getByText(/Sandbox agent network egress/)).toBeTruthy()
    expect(getPolicyPreferences).toHaveBeenCalledTimes(1)
    expect(getPref).not.toHaveBeenCalled()
  })
})
