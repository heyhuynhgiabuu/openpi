import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'
import { CustomizationsRail } from '../src/components/customizations/CustomizationsChrome'
import { GeneralPane } from '../src/components/customizations/GeneralPane'
import { WebPairingGate } from '../src/components/web/WebPairingGate'
import { WebWorkspacePickerModal } from '../src/components/web/WebWorkspacePickerModal'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  registerWebUnpairHandler,
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { SseFrame } from '../src/lib/daemon/sseStream'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'
import { ACTIVE_SESSION_STORAGE_KEY } from '../src/lib/daemon/webOpenPiState'
import type { SessionReady } from '../src/lib/ipc'

afterEach(() => {
  resetRuntimeCapabilities()
  registerWebUnpairHandler(null)
  sessionStorage.clear()
  vi.restoreAllMocks()
})

function makeFakeClient() {
  let globalHandler: ((frame: SseFrame) => void) | null = null
  const convClosers = new Map<number, ReturnType<typeof vi.fn>>()
  const readyFor = (id: number): SessionReady => ({
    runtime: 'durable',
    sessionId: `durable-${id}`,
    sessionFile: `durable://${id}`,
    cwd: '/repo',
    rootCwd: '/repo',
    model: null,
    thinkingLevel: 'medium',
    sessionName: `Session ${id}`,
  })
  let openMetaDeferred: { resolve: (value: SessionReady) => void } | null = null
  const rpc = vi.fn(
    async (
      method: string,
      params: Record<string, unknown> = {},
      schema?: z.ZodType<unknown, z.ZodTypeDef, unknown>
    ) => {
      let result: unknown = null
      if (method === 'sessions.list') {
        result = [
          {
            path: 'durable://1',
            id: 'durable-1',
            cwd: '/repo',
            workspacePath: '/repo',
            workspaceName: 'repo',
            title: 'First',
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
      } else if (method === 'sessions.openMeta') {
        if (openMetaDeferred) {
          const deferred = openMetaDeferred
          openMetaDeferred = null
          result = await new Promise<SessionReady>((r) => (deferred.resolve = r))
        } else {
          result = readyFor(Number(params.conversationId))
        }
      } else if (method === 'sessions.create') {
        result = { conversationId: 2, sessionPath: 'durable://2' }
      } else if (method === 'sessions.fork') {
        result = readyFor(3)
      } else if (method === 'sessions.navigateTree') {
        result = { cancelled: false, leafId: 'e2', activeConversationId: 4 }
      } else if (method === 'workspaces.list') {
        result = [{ path: '/repo', displayName: 'repo', lastOpenedAt: null, sessionCount: 1 }]
      }
      return schema ? schema.parse(result) : result
    }
  )
  const client: DaemonClient = {
    baseUrl: 'http://127.0.0.1:8788',
    pair: vi.fn(async (code: string) => {
      if (code === '123456') return { deviceToken: 'tok-ok', deviceName: 'Test' }
      throw new DaemonRpcError(401, 'invalid_code', 'Invalid code')
    }),
    health: vi.fn(async () => ({ ok: true })),
    capabilities: vi.fn(async () => ({ controlEnabled: true, hasActiveSession: false })),
    // SAFETY: test double matches `DaemonClient.rpc` generic signature for invoked routes.
    rpc: rpc as DaemonClient['rpc'],
    openEventsStream: vi.fn(({ conversationId, onFrame }) => {
      globalHandler = onFrame
      const stop = vi.fn()
      if (conversationId != null) convClosers.set(conversationId, stop)
      return stop
    }),
    openGlobalEvents: vi.fn(({ onFrame }) => ((globalHandler = onFrame), vi.fn())),
    openConversationEvents: vi.fn((id) => {
      const stop = vi.fn()
      convClosers.set(id, stop)
      return stop
    }),
    openFileSession: vi.fn(async () => 1800),
    closeFileSession: vi.fn(async () => undefined),
    ...STUB_DAEMON_TICKET_METHODS,
  }
  return {
    client,
    rpc,
    convClosers,
    emitGlobal: (frame: SseFrame) => globalHandler?.(frame),
    deferNextOpenMeta: () => {
      const holder: { resolve: (value: SessionReady) => void } = {
        resolve: () => undefined,
      }
      openMetaDeferred = holder
      return (id: number) => holder.resolve(readyFor(id))
    },
  }
}

describe('WebOpenPiAdapter', () => {
  it('replays initial SessionReady to multiple subscribers until the next live emit', async () => {
    const fake = makeFakeClient()
    const adapter = createWebOpenPiAdapter({
      client: fake.client,
      requestWorkspacePick: async () => ({ cancelled: false, path: '/repo' }),
    })

    await adapter.bootstrap()
    const first: Array<string | null | undefined> = []
    const second: Array<string | null | undefined> = []
    adapter.api.onSessionReady((r) => first.push(r.sessionFile))
    adapter.api.onSessionReady((r) => second.push(r.sessionFile))
    await Promise.resolve()

    expect(first).toEqual(['durable://1'])
    expect(second).toEqual(['durable://1'])
    adapter.dispose()
  })

  it('does not write sessionStorage or emit when disposed mid-flight', async () => {
    const fake = makeFakeClient()
    const adapter = createWebOpenPiAdapter({
      client: fake.client,
      requestWorkspacePick: async () => ({ cancelled: false, path: '/repo' }),
    })
    const seen: Array<string | null | undefined> = []
    adapter.api.onSessionReady((r) => seen.push(r.sessionFile))

    const resolveOpen = fake.deferNextOpenMeta()
    const bootPromise = adapter.bootstrap()
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith(
        'sessions.openMeta',
        { conversationId: 1 },
        expect.anything()
      )
    )
    adapter.dispose()
    resolveOpen(1)
    await bootPromise

    expect(seen).toEqual([])
    expect(sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)).toBeNull()
  })
  it('manages per-tab sessions, branch navigation, SSE subscriptions, dismissed prompts, and safe external links', async () => {
    const fake = makeFakeClient()
    const adapter = createWebOpenPiAdapter({
      client: fake.client,
      requestWorkspacePick: async () => ({ cancelled: false, path: '/repo' }),
    })
    const readyFiles: Array<string | null | undefined> = []
    const events: unknown[] = []
    adapter.api.onSessionReady((r) => readyFiles.push(r.sessionFile))
    adapter.api.onSessionEvent((e) => events.push(e))

    await adapter.bootstrap()
    expect(readyFiles.at(-1)).toBe('durable://1')

    await adapter.api.newSession('/repo')
    expect(readyFiles.at(-1)).toBe('durable://2')

    await adapter.api.forkSession()
    expect(readyFiles.at(-1)).toBe('durable://3')

    const nav = await adapter.api.navigateSessionTree({ path: 'durable://3', entryId: 'e1' })
    expect(nav).toEqual({ cancelled: false, leafId: 'e2' })
    expect(readyFiles.at(-1)).toBe('durable://4')

    await adapter.api.subscribeConversationView(4)
    expect(fake.convClosers.has(4)).toBe(true)
    await adapter.api.unsubscribeConversationView(4)
    expect(fake.convClosers.get(4)).toHaveBeenCalledTimes(1)

    fake.emitGlobal({ event: 'extension_ui_dismissed', data: { id: 'gate:9' } })
    expect(events).toContainEqual({
      type: 'ui_prompt_end',
      id: 'gate:9',
      kind: 'gate',
      title: '',
    })

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    await expect(adapter.api.openExternal('javascript:alert(1)')).rejects.toThrow(/http/)
    await adapter.api.openExternal('https://example.com')
    expect(openSpy).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer')

    adapter.dispose()
  })
})

describe('WebPairingGate, WebWorkspacePickerModal, and capability gating', () => {
  it('pairs with valid code and selects a registered workspace', async () => {
    const fake = makeFakeClient()
    const onPaired = vi.fn()
    const pairView = render(() => <WebPairingGate client={fake.client} onPaired={onPaired} />)
    const input = pairView.getByPlaceholderText('000000')
    await fireEvent.input(input, { target: { value: '123456' } })
    await fireEvent.click(pairView.getByRole('button', { name: 'Pair device' }))
    await waitFor(() => expect(onPaired).toHaveBeenCalledWith('tok-ok'))

    const onSelect = vi.fn()
    const picker = render(() => (
      <WebWorkspacePickerModal
        open={true}
        client={fake.client}
        onSelect={onSelect}
        onClose={vi.fn()}
      />
    ))
    await waitFor(() => expect(picker.getByText('/repo')).toBeTruthy())
    await fireEvent.click(picker.getByText('/repo'))
    expect(onSelect).toHaveBeenCalledWith('/repo')
  })

  it('hides desktop-only UI surfaces and wires Unpair in Web mode', async () => {
    const unpair = vi.fn()
    registerWebUnpairHandler(unpair)
    setRuntimeCapabilities({
      isWebMode: true,
      controlEnabled: true,
      browserAvailable: false,
      canRevealFile: false,
      canManageRemoteHost: false,
      canManageDevices: false,
      canUpdateApp: false,
    })

    const more = render(() => (
      <TopBarMoreMenu
        sessionName="S"
        sessionPath="durable://1"
        workspacePath="/repo"
        isPinned={false}
        onRename={vi.fn()}
        onNewSession={vi.fn()}
      />
    ))
    await fireEvent.click(more.getByRole('button', { name: 'More session actions' }))
    expect(more.queryByText(/Reveal in|Show in/i)).toBeNull()

    const rail = render(() => (
      <CustomizationsRail
        activeType="general"
        counts={{ extensions: 0, skills: 0, prompts: 0, themes: 0, packages: 0 }}
        searchQuery=""
        onSearchChange={vi.fn()}
        appName="OpenPi"
        appVersionLabel="v0.11.1"
        onSelectTab={vi.fn()}
        onOpenChangelog={vi.fn()}
      />
    ))
    expect(rail.queryByText('Remote & Network')).toBeNull()

    window.openpi = {
      getPref: async () => null,
      setPref: async () => undefined,
      // SAFETY: test supplies only the preference methods read by `GeneralPane`.
    } as unknown as typeof window.openpi
    const general = render(() => (
      <GeneralPane appVersionLabel="v0.11.1" highlightedSectionId={null} onError={vi.fn()} />
    ))
    await waitFor(() => expect(general.getByText('Daemon Connection')).toBeTruthy())
    expect(general.queryByText('Updates')).toBeNull()
    await fireEvent.click(general.getByRole('button', { name: 'Sign out / Unpair' }))
    expect(unpair).toHaveBeenCalledTimes(1)
  })
})
