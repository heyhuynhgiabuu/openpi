import { render } from '@solidjs/web'
import { createSignal, flush, untrack } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonRpcError } from '../src/lib/daemon/daemonClient'
import { formatTerminalOpenError } from '../src/components/terminal/terminalTabs'

const written: string[] = []
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: Record<string, unknown> = {}
    buffer = { active: { length: 0, getLine: () => null } }
    loadAddon = () => {}
    open = () => {}
    write = (chunk: string) => written.push(chunk)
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

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as typeof ResizeObserver

beforeEach(() => {
  written.length = 0
})

afterEach(() => {
  document.body.innerHTML = ''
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

describe('TerminalPane exited guard and workspace_not_allowed error copy', () => {
  it('formats workspace_not_allowed with sanitized long paths and keeps fallback for other errors', () => {
    const longSuffix = 'nested/'.repeat(20) + 'repo'
    const dirtyCwd = `/Users/\x1b[31mme/\x9b31m\u202e${longSuffix}`
    const msg = formatTerminalOpenError(
      new DaemonRpcError(403, 'workspace_not_allowed', 'Workspace is not authorized'),
      dirtyCwd
    )
    const expectedCwd = `/Users/[31mme/31m${longSuffix}`
    expect(msg).toContain(expectedCwd)
    expect(msg).toContain(`coca workspace add "${expectedCwd}"`)
    expect(msg).not.toContain('Workspace is not authorized')
    expect(hasUnsafeControl(msg)).toBe(false)
    expect(formatTerminalOpenError(new Error('boom'), '/repo')).toBe(
      'Failed to open terminal: Error: boom'
    )
  })

  it('writes [Process exited] without attach/create/detach/close when mounted with exited=true', async () => {
    const { TerminalPane } = await import('../src/components/terminal/TerminalPane')
    const [attach, create, detach, close] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
    mockOpenPiPty({ attach, create, detach, close })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const dispose = render(
      () => (
        <TerminalPane
          id="t-exited"
          ptyId="00000000-0000-4000-8000-000000000055"
          exited
          cwd="/repo"
          isVisible
        />
      ),
      host
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(written).toEqual(['\r\n[Process exited]\r\n'])
    expect([attach.mock.calls.length, create.mock.calls.length]).toEqual([0, 0])
    dispose()
    flush()
    expect([detach.mock.calls.length, close.mock.calls.length]).toEqual([0, 0])
  })

  it('writes sanitized workspace_not_allowed guidance when pty.create fails', async () => {
    const { TerminalPane } = await import('../src/components/terminal/TerminalPane')
    const dirtyCwd = '/Users/\x1b[31mme/\x9b31m\u202edemo'
    mockOpenPiPty({
      create: vi.fn(async () => {
        throw new DaemonRpcError(403, 'workspace_not_allowed', 'Workspace is not authorized')
      }),
      detach: vi.fn(),
      close: vi.fn(),
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const dispose = render(() => <TerminalPane id="t-err" cwd={dirtyCwd} isVisible />, host)
    await new Promise((r) => setTimeout(r, 10))
    const text = written.join('')
    expect(text).toContain('/Users/[31mme/31mdemo')
    expect(text).toContain('coca workspace add "/Users/[31mme/31mdemo"')
    expect(text).not.toContain('Workspace is not authorized')
    expect(hasUnsafeControl(text.replaceAll('\r', '').replaceAll('\n', ''))).toBe(false)
    dispose()
  })

  it('passes exited=true when TerminalPanel closes and reopens after a shell exits', async () => {
    vi.resetModules()
    const seenProps: Array<{ ptyId?: string; exited?: boolean }> = []
    vi.doMock('../src/components/terminal/OutputPane', () => ({ OutputPane: () => <div /> }))
    vi.doMock('../src/components/terminal/TerminalSelectionAction', () => ({
      TerminalSelectionAction: () => null,
    }))
    vi.doMock('../src/components/terminal/TerminalPane', () => ({
      TerminalPane: (props: {
        id: string
        ptyId?: string
        exited?: boolean
        onExit?: (id: string) => void
      }) => {
        seenProps.push({ ptyId: untrack(() => props.ptyId), exited: untrack(() => props.exited) })
        return <button class="stub-exit" onClick={() => props.onExit?.(props.id)} />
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
    const host = document.createElement('div')
    document.body.appendChild(host)
    const dispose = render(
      () => (
        <TerminalPanel cwd="/repo" isOpen={isOpen()} newTerminalRequest={0} onClose={() => {}} />
      ),
      host
    )
    await new Promise((r) => setTimeout(r, 10))
    flush()
    expect(seenProps.at(-1)).toEqual({ ptyId, exited: false })
    host.querySelector<HTMLButtonElement>('.stub-exit')?.click()
    flush()
    setIsOpen(false)
    flush()
    setIsOpen(true)
    flush()
    expect(seenProps.at(-1)).toEqual({ ptyId, exited: true })
    dispose()
  })
})
