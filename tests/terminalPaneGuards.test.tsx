import { render } from '@solidjs/web'
import { createSignal, flush, untrack } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatTerminalExitBanner,
  formatTerminalOpenError,
} from '../src/components/terminal/terminalTabs'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { createWebPtyClient } from '../src/lib/daemon/webOpenPiPty'
import { MAX_RECONNECT_ATTEMPTS } from '../src/lib/daemon/webOpenPiPtyHelpers'
import type { PtyExit } from '../src/lib/ipc'

const written: string[] = []
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: Record<string, unknown> = {}
    buffer = { active: { length: 0, getLine: () => null } }
    loadAddon() {}
    open() {}
    write = (chunk: string) => written.push(chunk)
    dispose() {}
    onData = () => ({ dispose() {} })
    onTitleChange = () => ({ dispose() {} })
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}))
vi.mock('../src/components/terminal/terminalSelectionBridge', () => ({
  attachTerminalSelectionBridge: () => ({ sync() {}, dispose() {} }),
}))

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as typeof ResizeObserver

const originalOpenPi = Object.getOwnPropertyDescriptor(window, 'openpi')

beforeEach(() => {
  written.length = 0
})

afterEach(() => {
  document.body.innerHTML = ''
  if (originalOpenPi) Object.defineProperty(window, 'openpi', originalOpenPi)
  else Reflect.deleteProperty(window, 'openpi')
  vi.useRealTimers()
  resetRuntimeCapabilities()
  vi.doUnmock('../src/components/terminal/TerminalPane')
  vi.doUnmock('../src/components/terminal/OutputPane')
  vi.doUnmock('../src/components/terminal/TerminalSelectionAction')
  flush()
})

function mockOpenPiPty(pty: Record<string, unknown>) {
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      getPref: vi.fn(async () => null),
      setPref: vi.fn(async () => undefined),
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

const hasUnsafeControl = (value: string): boolean =>
  [...value].some((ch) => {
    const code = ch.charCodeAt(0)
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x202e
  })

describe('TerminalPane exited guard, disconnect reconnect, and error copy', () => {
  it('single-quotes workspace_not_allowed paths safely, handles empty cwd, and sanitizes fallback errors', () => {
    const msg = formatTerminalOpenError(
      new DaemonRpcError(403, 'workspace_not_allowed', 'Workspace is not authorized'),
      ` /Users/\x1b[31mme/\x9b31m\u202e"$(id)"\`ls\`$HOME/o'neil `
    )
    expect(msg).toContain(`" /Users/[31mme/31m"$(id)"\`ls\`$HOME/o'neil "`)
    expect(msg).toContain(`coca workspace add ' /Users/[31mme/31m"$(id)"\`ls\`$HOME/o'\\''neil '`)
    expect(msg).not.toContain('Workspace is not authorized')
    expect(hasUnsafeControl(msg)).toBe(false)

    const emptyMsg = formatTerminalOpenError(
      new DaemonRpcError(403, 'workspace_not_allowed', 'Workspace is not authorized'),
      ' \x1b\u202e '
    )
    expect(emptyMsg).toContain('workspace is not registered')
    expect(emptyMsg).not.toContain("coca workspace add '")
    const fallback = formatTerminalOpenError(new Error('boom \x1b[31m\u202ebad'), '/repo')
    expect(fallback).toBe('Failed to open terminal: Error: boom [31mbad')
    expect(hasUnsafeControl(fallback)).toBe(false)
  })

  it('writes [Process exited] without attach/create/detach/close when mounted with exited=true', async () => {
    const { TerminalPane } = await import('../src/components/terminal/TerminalPane')
    const [attach, create, detach, close] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
    mockOpenPiPty({ attach, create, detach, close })
    const host = document.body.appendChild(document.createElement('div'))
    const ptyId = '00000000-0000-4000-8000-000000000055'
    const dispose = render(
      () => <TerminalPane id="t-exited" ptyId={ptyId} exited cwd="/repo" isVisible />,
      host
    )
    await vi.waitFor(() => expect(written).toEqual(['\r\n[Process exited]\r\n']))
    expect([attach.mock.calls.length, create.mock.calls.length]).toEqual([0, 0])
    dispose()
    flush()
    expect([detach.mock.calls.length, close.mock.calls.length]).toEqual([0, 0])
  })

  it('writes sanitized single-quoted workspace_not_allowed guidance when pty.create fails', async () => {
    const { TerminalPane } = await import('../src/components/terminal/TerminalPane')
    mockOpenPiPty({
      create: vi.fn(async () => {
        throw new DaemonRpcError(403, 'workspace_not_allowed', 'Workspace is not authorized')
      }),
      detach: vi.fn(),
      close: vi.fn(),
    })
    const host = document.body.appendChild(document.createElement('div'))
    const dispose = render(
      () => <TerminalPane id="t-err" cwd={"/Users/\x1b[31mme/\x9b31m\u202edemo's"} isVisible />,
      host
    )
    await vi.waitFor(() => expect(written.length).toBeGreaterThan(0))
    const text = written.join('')
    expect(text).toContain("coca workspace add '/Users/[31mme/31mdemo'\\''s'")
    expect(text).not.toContain('Workspace is not authorized')
    expect(hasUnsafeControl(text.replaceAll('\r', '').replaceAll('\n', ''))).toBe(false)
    dispose()
  })

  it('keeps disconnected tabs reattachable on remount while locking confirmed exits', async () => {
    const { TerminalPane } = await import('../src/components/terminal/TerminalPane')
    const ptyId = '00000000-0000-4000-8000-000000000066'
    const exitBox: { emit?: (payload: PtyExit) => void } = {}
    const [onExit, attach, detach] = [vi.fn(), vi.fn(async () => ptyId), vi.fn()]
    mockOpenPiPty({
      attach,
      create: vi.fn(async () => 'unexpected-create'),
      detach,
      close: vi.fn(),
      onExit: (cb: (payload: PtyExit) => void) => ((exitBox.emit = cb), () => delete exitBox.emit),
    })
    const host = document.body.appendChild(document.createElement('div'))
    const dispose1 = render(
      () => <TerminalPane id="t-disc" ptyId={ptyId} cwd="/repo" isVisible onExit={onExit} />,
      host
    )
    await vi.waitFor(() => expect(exitBox.emit).toBeDefined())
    exitBox.emit?.({ id: ptyId, code: -1, disconnected: true })
    expect(written.at(-1)).toBe(formatTerminalExitBanner(true))
    expect(onExit).not.toHaveBeenCalled()
    dispose1()
    expect(detach).not.toHaveBeenCalled()
    const dispose2 = render(
      () => <TerminalPane id="t-disc" ptyId={ptyId} cwd="/repo" isVisible onExit={onExit} />,
      host
    )
    await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(2))
    exitBox.emit?.({ id: ptyId, code: 0 })
    expect(written.at(-1)).toBe(formatTerminalExitBanner(false))
    expect(onExit).toHaveBeenCalledWith('t-disc')
    dispose2()
  })

  it('passes exited=true when TerminalPanel closes and reopens after a confirmed shell exit', async () => {
    vi.resetModules()
    const seenProps: Array<{ ptyId?: string; exited?: boolean }> = []
    vi.doMock('../src/components/terminal/OutputPane', () => ({ OutputPane: () => <div /> }))
    vi.doMock('../src/components/terminal/TerminalSelectionAction', () => ({
      TerminalSelectionAction: () => null,
    }))
    vi.doMock('../src/components/terminal/TerminalPane', () => ({
      TerminalPane: (p: {
        id: string
        ptyId?: string
        exited?: boolean
        onExit?: (id: string) => void
      }) => {
        seenProps.push({ ptyId: untrack(() => p.ptyId), exited: untrack(() => p.exited) })
        return <button class="stub-exit" onClick={() => p.onExit?.(p.id)} />
      },
    }))
    const { TerminalPanel } = await import('../src/components/terminal/TerminalPanel')
    const ptyId = '00000000-0000-4000-8000-000000000077'
    mockOpenPiPty({
      list: vi.fn(async () => [
        { id: ptyId, cwd: '/repo', cols: 80, rows: 24, createdAt: 1, alive: true, exitCode: null },
      ]),
      attach: vi.fn(async () => ptyId),
      create: vi.fn(async () => 'should-not-spawn'),
      detach: vi.fn(),
      close: vi.fn(),
    })
    const [isOpen, setIsOpen] = createSignal(true)
    const host = document.body.appendChild(document.createElement('div'))
    const dispose = render(
      () => (
        <TerminalPanel cwd="/repo" isOpen={isOpen()} newTerminalRequest={0} onClose={() => {}} />
      ),
      host
    )
    await vi.waitFor(() => expect(seenProps.at(-1)).toEqual({ ptyId, exited: false }))
    host.querySelector<HTMLButtonElement>('.stub-exit')?.click()
    flush()
    setIsOpen(false)
    flush()
    setIsOpen(true)
    flush()
    expect(seenProps.at(-1)).toEqual({ ptyId, exited: true })
    dispose()
  })

  it('emits disconnected=true when createWebPtyClient exhausts reconnect attempts, unlike 404', async () => {
    vi.useFakeTimers()
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    const ptyId = '00000000-0000-4000-8000-000000000088'
    let failTicket: Error | null = null
    const sockets: MiniWs[] = []
    class MiniWs {
      static readonly OPEN = 1
      readyState = 0
      listeners = new Map<string, Set<() => void>>()
      constructor() {
        sockets.push(this)
      }
      addEventListener(t: string, fn: () => void) {
        this.listeners.set(t, (this.listeners.get(t) ?? new Set()).add(fn))
      }
      emit(t: string) {
        for (const fn of this.listeners.get(t) ?? []) fn()
      }
      send() {}
      close() {}
    }
    const client = {
      rpc: vi.fn(async () => ({ killed: true })),
      requestPtyAttachTicket: vi.fn(async () => {
        if (failTicket) throw failTicket
        return { ticket: 't', expiresInMs: 60_000 }
      }),
      buildPtyAttachWsUrl: () => 'ws://127.0.0.1/pty',
    }
    const pty = createWebPtyClient(client as unknown as DaemonClient, {
      webSocketCtor: MiniWs as unknown as typeof WebSocket,
    })
    const exits: PtyExit[] = []
    pty.onExit((e) => exits.push(e))
    const openNext = async () => {
      const p = pty.attach(ptyId)
      await Promise.resolve()
      const ws = sockets.at(-1)
      if (!ws) throw new Error('expected socket')
      ws.readyState = MiniWs.OPEN
      ws.emit('open')
      await p
      await vi.advanceTimersByTimeAsync(0)
      return ws
    }

    const ws1 = await openNext()
    failTicket = new Error('network down')
    ws1.emit('close')
    for (let i = 0; i <= MAX_RECONNECT_ATTEMPTS; i += 1) await vi.advanceTimersByTimeAsync(10_000)
    expect(exits).toEqual([{ id: ptyId, code: -1, disconnected: true }])

    failTicket = null
    const ws2 = await openNext()
    failTicket = new DaemonRpcError(404, 'pty_not_found')
    ws2.emit('close')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(exits.at(-1)).toEqual({ id: ptyId, code: -1 })
    pty.dispose()
  })
})
