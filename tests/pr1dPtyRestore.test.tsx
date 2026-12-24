import { render } from '@solidjs/web'
import { flush, onSettled } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { createWebPtyClient } from '../src/lib/daemon/webOpenPiPty'
import { isPtyNotFoundError } from '../src/lib/daemon/webOpenPiPtyHelpers'

vi.mock('../src/components/terminal/OutputPane', () => ({
  OutputPane: () => <div class="output-stub" />,
}))
vi.mock('../src/components/terminal/TerminalSelectionAction', () => ({
  TerminalSelectionAction: () => null,
}))
vi.mock('../src/components/terminal/TerminalPane', () => ({
  TerminalPane: (props: { id: string; ptyId?: string; isVisible: boolean }) => {
    onSettled(() => {
      if (props.ptyId) void window.openpi.pty.attach?.(props.ptyId)
      return () => {
        if (props.ptyId) window.openpi.pty.detach?.(props.ptyId)
      }
    })
    return <div data-pane-id={props.id} data-pty-id={props.ptyId ?? ''} />
  },
}))

import { TerminalPanel } from '../src/components/terminal/TerminalPanel'

class FakeWs {
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  closed = false
  private listeners = new Map<string, Array<(ev: unknown) => void>>()
  constructor(readonly url: string) {}
  addEventListener(type: string, cb: (ev: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb])
  }
  emit(type: string, ev: unknown = {}) {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(ev)
  }
  send() {}
  close() {
    if (this.closed) return
    this.closed = true
    this.readyState = FakeWs.CLOSED
    queueMicrotask(() => this.emit('close'))
  }
}

afterEach(() => {
  resetRuntimeCapabilities()
  vi.useRealTimers()
  document.body.innerHTML = ''
  flush()
})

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
    const list = vi.fn(async () => sessions)
    const attach = vi.fn(async (id: string) => id)
    const detach = vi.fn()
    const close = vi.fn()
    const create = vi.fn(async () => 'new-pty')
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        getPref: vi.fn(async () => null),
        setPref: vi.fn(async () => undefined),
        pty: {
          create,
          attach,
          list,
          detach,
          close,
          write: vi.fn(),
          resize: vi.fn(),
          onData: () => () => {},
          onExit: () => () => {},
        },
      },
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const dispose = render(
      () => <TerminalPanel cwd="/repo" isOpen newTerminalRequest={0} onClose={() => {}} />,
      host
    )
    flush()
    await new Promise((r) => setTimeout(r, 0))
    flush()

    // All 6 tabs are listed, yet only tab 1 mounts and attaches (staying within MAX_PTYS_PER_DEVICE = 4).
    const tabButtons = [...host.querySelectorAll<HTMLButtonElement>('.terminal-tab-label')]
    expect(tabButtons).toHaveLength(6)
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach).toHaveBeenLastCalledWith(sessions[0]?.id)
    expect(create).not.toHaveBeenCalled()

    // Switching to tab 5 detaches tab 1 and attaches tab 5 (still 1 active WS slot).
    tabButtons[4]?.click()
    flush()
    expect(detach).toHaveBeenCalledWith(sessions[0]?.id)
    expect(attach).toHaveBeenCalledTimes(2)
    expect(attach).toHaveBeenLastCalledWith(sessions[4]?.id)

    // Clicking X on hidden tab 3 explicitly kills its persistent PTY.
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
    const client = {
      rpc,
      requestPtyAttachTicket: vi.fn(async (id: string) => ({
        ok: true as const,
        ticket: 't',
        expiresAt: Date.now() + 30_000,
        ttlSeconds: 30,
        ptyId: id,
        wsPath: `/api/v1/pty/${id}/attach`,
      })),
      buildPtyAttachWsUrl: (id: string, t: string) =>
        `ws://localhost:8788/api/v1/pty/${id}/attach?ticket=${t}`,
    }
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
    ws1.emit('close')
    pty.detach(ptyId)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(exits).toEqual([])
    expect(rpc).not.toHaveBeenCalledWith('pty.kill', expect.anything())
    expect(sockets).toHaveLength(1)
    pty.dispose()
  })
})
