import { render } from '@solidjs/web'
import { createSignal, flush, onSettled } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { createWebPtyClient } from '../src/lib/daemon/webOpenPiPty'
import { isPtyNotFoundError } from '../src/lib/daemon/webOpenPiPtyHelpers'

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: Record<string, unknown> = {}
    buffer = { active: { length: 0, getLine: () => null } }
    loadAddon = () => {}
    open = () => {}
    write = () => {}
    dispose = () => {}
    onData = () => ({ dispose() {} })
    onTitleChange = () => ({ dispose() {} })
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = () => {}
  },
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss = () => {}
    dispose = () => {}
  },
}))
vi.mock('../src/components/terminal/terminalSelectionBridge', () => ({
  attachTerminalSelectionBridge: () => ({ sync() {}, dispose() {} }),
}))
vi.mock('../src/components/terminal/OutputPane', () => ({ OutputPane: () => <div /> }))
vi.mock('../src/components/terminal/TerminalSelectionAction', () => ({
  TerminalSelectionAction: () => null,
}))
vi.mock('../src/components/terminal/TerminalPane', () => ({
  TerminalPane: (props: {
    id: string
    ptyId?: string
    isVisible: boolean
    onExit?: (id: string) => void
  }) => {
    onSettled(() => {
      if (props.ptyId) void window.openpi.pty.attach?.(props.ptyId)
      return () => {
        if (props.ptyId) window.openpi.pty.detach?.(props.ptyId)
      }
    })
    return (
      <div data-pane-id={props.id} data-pty-id={props.ptyId ?? ''}>
        <button class="stub-exit" onClick={() => props.onExit?.(props.id)} />
      </div>
    )
  },
}))

import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import { TerminalPanel } from '../src/components/terminal/TerminalPanel'

class FakeWs {
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  closed = false
  sent: string[] = []
  private listeners = new Map<string, Array<(ev: unknown) => void>>()
  constructor(readonly url: string) {}
  addEventListener = (type: string, cb: (ev: unknown) => void) => {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb])
  }
  emit = (type: string, ev: unknown = {}) => {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(ev)
  }
  send = (data: string) => this.sent.push(data)
  close = () => {
    if (this.closed) return
    this.closed = true
    this.readyState = FakeWs.CLOSED
    queueMicrotask(() => this.emit('close'))
  }
}

// SAFETY: jsdom omits ResizeObserver; TerminalPane only calls observe/disconnect.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as typeof ResizeObserver

afterEach(() => {
  resetRuntimeCapabilities()
  vi.useRealTimers()
  document.body.innerHTML = ''
  flush()
})

function mockOpenPiPty(pty: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      ...extra,
      pty: {
        write: vi.fn(),
        resize: vi.fn(),
        onData: () => () => {},
        onExit: () => () => {},
        ...pty,
      },
    },
  })
}

describe('PR 1d Option A on-demand PTY restore & detach', () => {
  it('mounts only the active restored tab when >4 surviving shells exist, detaches on switch, and kills hidden tab on close', async () => {
    const sessions = Array.from({ length: 6 }, (_, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i + 1}`,
      cwd: '/repo',
      cols: 80,
      rows: 24,
      createdAt: i + 1,
      alive: true,
      exitCode: null,
    }))
    const [list, attach] = [vi.fn(async () => sessions), vi.fn(async (id: string) => id)]
    const [detach, close, create] = [vi.fn(), vi.fn(), vi.fn(async () => 'new-pty')]
    mockOpenPiPty(
      { create, attach, list, detach, close },
      { getPref: vi.fn(async () => null), setPref: vi.fn(async () => undefined) }
    )

    const host = document.createElement('div')
    document.body.appendChild(host)
    const dispose = render(
      () => <TerminalPanel cwd="/repo" isOpen newTerminalRequest={0} onClose={() => {}} />,
      host
    )
    flush()
    await new Promise((r) => setTimeout(r, 0))
    flush()

    const tabButtons = [...host.querySelectorAll<HTMLButtonElement>('.terminal-tab-label')]
    expect(tabButtons).toHaveLength(6)
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach).toHaveBeenLastCalledWith(sessions[0]?.id)
    expect(create).not.toHaveBeenCalled()
    tabButtons[4]?.click()
    flush()
    expect(detach).toHaveBeenCalledWith(sessions[0]?.id)
    expect(attach).toHaveBeenCalledTimes(2)
    expect(attach).toHaveBeenLastCalledWith(sessions[4]?.id)
    // Exiting tab 5 and switching to tab 1 keeps tab 5's pane mounted (preserving output).
    host.querySelector<HTMLButtonElement>('.stub-exit')?.click()
    flush()
    tabButtons[0]?.click()
    flush()
    expect(host.querySelector(`[data-pty-id="${sessions[4]?.id}"]`)).not.toBeNull()
    const closeButtons = [...host.querySelectorAll<HTMLButtonElement>('.terminal-tab-close')]
    closeButtons[2]?.click()
    flush()
    expect(close).toHaveBeenCalledWith(sessions[2]?.id)

    dispose()
    flush()
  })

  it('detaches open WS and cancels pending reconnect without calling pty.kill or emitting onExit, and distinguishes 404 vs 429', async () => {
    vi.useFakeTimers()
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    flush()
    expect(isPtyNotFoundError(new DaemonRpcError(404, 'pty_not_found'))).toBe(true)
    expect(isPtyNotFoundError(new DaemonRpcError(429, 'too_many_requests'))).toBe(false)

    const ptyId = '00000000-0000-4000-8000-000000000091'
    const sockets: FakeWs[] = []
    class Tracked extends FakeWs {
      constructor(u: string) {
        super(u)
        sockets.push(this)
      }
    }
    const rpc = vi.fn(async () => ({ killed: true }))
    const client = { rpc, ...STUB_DAEMON_TICKET_METHODS }
    const pty = createWebPtyClient(
      // SAFETY: test double supplies only ticket methods called by `createWebPtyClient`.
      client as unknown as DaemonClient,
      // SAFETY: fake WebSocket implements the subset exercised by `createWebPtyClient`.
      { webSocketCtor: Tracked as unknown as typeof WebSocket }
    )
    const exits: number[] = []
    pty.onExit((p) => exits.push(p.code))
    const pending = pty.attach(ptyId)
    await Promise.resolve()
    const ws1 = sockets[0]
    if (!ws1) throw new Error('expected ws1')
    ws1.readyState = FakeWs.OPEN
    ws1.emit('open')
    await pending
    await vi.advanceTimersByTimeAsync(0)
    // Detach on an actively open WS must close without sending {"type":"close"}, killing, or exiting.
    pty.detach(ptyId)
    expect(ws1.closed).toBe(true)
    expect(ws1.sent.some((s) => s.includes('"type":"close"'))).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect({ exits, sockets: sockets.length }).toEqual({ exits: [], sockets: 1 })
    expect(rpc).not.toHaveBeenCalledWith('pty.kill', expect.anything())

    // Explicit close() on an open WS sends {"type":"close"} before marking closed and calls pty.kill.
    const p2 = pty.attach(ptyId)
    await Promise.resolve()
    const ws2 = sockets[1]
    if (!ws2) throw new Error('expected ws2')
    ws2.readyState = FakeWs.OPEN
    ws2.emit('open')
    await p2
    pty.close(ptyId)
    expect(ws2.sent.some((s) => s.includes('"type":"close"'))).toBe(true)
    expect(rpc).toHaveBeenCalledWith('pty.kill', { ptyId })
    pty.dispose()
  })

  it('detaches instead of killing when real TerminalPane unmounts during in-flight attach, and distinguishes 404 vs 429', async () => {
    const { TerminalPane } = await vi.importActual<
      typeof import('../src/components/terminal/TerminalPane')
    >('../src/components/terminal/TerminalPane')
    const deferred: { resolve?: (id: string) => void } = {}
    const ptyId = '00000000-0000-4000-8000-0000000000aa'
    const detach = vi.fn()
    const close = vi.fn()
    const create = vi.fn(async () => 'fresh-id')
    const onPtyIdChange = vi.fn()
    mockOpenPiPty({
      attach: vi.fn(() => new Promise<string>((r) => (deferred.resolve = r))),
      detach,
      close,
      create,
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const [livePtyId, setLivePtyId] = createSignal<string | undefined>(ptyId)
    const dispose = render(
      () => (
        <TerminalPane
          id="t1"
          ptyId={livePtyId()}
          cwd="/repo"
          isVisible
          onPtyIdChange={onPtyIdChange}
        />
      ),
      host
    )
    await Promise.resolve()
    // Simulate workspace switch clearing tab()?.ptyId before unmount cleanup reads props.ptyId.
    setLivePtyId(undefined)
    flush()
    dispose()
    flush()
    expect(detach).toHaveBeenCalledTimes(1)
    expect(detach).toHaveBeenCalledWith(ptyId)
    deferred.resolve?.(ptyId)
    await new Promise((r) => setTimeout(r, 0))
    expect(detach).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()

    const setMode = (err: Error) => {
      ;(window.openpi.pty.attach as ReturnType<typeof vi.fn>).mockRejectedValueOnce(err)
    }
    setMode(new DaemonRpcError(429, 'too_many_requests'))
    const d429 = render(() => <TerminalPane id="t2" ptyId={ptyId} cwd="/repo" isVisible />, host)
    await new Promise((r) => setTimeout(r, 10))
    expect(create).not.toHaveBeenCalled()
    d429()

    setMode(new DaemonRpcError(404, 'pty_not_found'))
    const d404 = render(
      () => (
        <TerminalPane id="t3" ptyId={ptyId} cwd="/repo" isVisible onPtyIdChange={onPtyIdChange} />
      ),
      host
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(create).toHaveBeenCalledTimes(1)
    expect(onPtyIdChange).toHaveBeenCalledWith('t3', 'fresh-id')
    d404()
  })
})
