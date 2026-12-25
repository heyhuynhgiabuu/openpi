// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobilePreviewLogs } from '../src/components/mobile/MobilePreviewLogs'
import {
  appendPtyLogChunk,
  createPtyLogParser,
  parsePtyLogChunk,
} from '../src/components/mobile/mobilePtyLog'
import { useVisualViewport } from '../src/hooks/useVisualViewport'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { PtyData, PtyExit } from '../src/lib/ipc'

const originalOpenPi = Object.getOwnPropertyDescriptor(window, 'openpi')
const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')

afterEach(() => {
  cleanup()
  resetRuntimeCapabilities()
  if (originalOpenPi) Object.defineProperty(window, 'openpi', originalOpenPi)
  else Reflect.deleteProperty(window, 'openpi')
  if (originalVisualViewport) {
    Object.defineProperty(window, 'visualViewport', originalVisualViewport)
  } else {
    Reflect.deleteProperty(window, 'visualViewport')
  }
  if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight)
  document.documentElement.style.removeProperty('--mobile-vv-height')
  document.documentElement.style.removeProperty('--mobile-vv-offset-top')
  document.documentElement.style.removeProperty('--mobile-kb-inset')
  delete document.documentElement.dataset.keyboardOpen
  vi.restoreAllMocks()
})

describe('useVisualViewport', () => {
  it('syncs :root CSS variables and data-keyboard-open on resize/scroll and cleans up on unmount', async () => {
    const listeners = new Map<string, Set<() => void>>()
    const fakeVv = {
      height: 844,
      offsetTop: 0,
      addEventListener: (event: string, cb: () => void) => {
        const set = listeners.get(event) ?? new Set()
        set.add(cb)
        listeners.set(event, set)
      },
      removeEventListener: (event: string, cb: () => void) => {
        listeners.get(event)?.delete(cb)
      },
    }
    const emit = (event: string) => {
      for (const cb of listeners.get(event) ?? []) cb()
    }
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })

    function Probe() {
      const m = useVisualViewport()
      return <div data-testid="vv">{`${m().height}:${m().offsetTop}:${m().keyboardOpen}`}</div>
    }

    const { unmount } = render(() => <Probe />)
    flush()
    expect(document.documentElement.style.getPropertyValue('--mobile-vv-height')).toBe('844px')
    expect(document.documentElement.dataset.keyboardOpen).toBe('false')

    fakeVv.height = 500
    fakeVv.offsetTop = 24
    emit('resize')
    flush()
    expect(document.documentElement.style.getPropertyValue('--mobile-vv-height')).toBe('500px')
    expect(document.documentElement.style.getPropertyValue('--mobile-vv-offset-top')).toBe('24px')
    expect(document.documentElement.style.getPropertyValue('--mobile-kb-inset')).toBe('320px')
    expect(document.documentElement.dataset.keyboardOpen).toBe('true')
    expect(screen.getByTestId('vv').textContent).toBe('500:24:true')

    fakeVv.offsetTop = 300
    emit('scroll')
    flush()
    // Keyboard remains open even when iOS Safari pans offsetTop toward innerHeight - vv.height.
    expect(document.documentElement.style.getPropertyValue('--mobile-vv-offset-top')).toBe('300px')
    expect(document.documentElement.dataset.keyboardOpen).toBe('true')
    expect(screen.getByTestId('vv').textContent).toBe('500:300:true')

    // Pinch-zoom shrinks vv.height without opening the software keyboard.
    Object.assign(fakeVv, { scale: 1.5, height: 500, offsetTop: 0 })
    emit('resize')
    flush()
    expect(document.documentElement.dataset.keyboardOpen).toBe('false')

    unmount()
    expect(document.documentElement.style.getPropertyValue('--mobile-vv-height')).toBe('')
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined()
    expect(listeners.get('resize')?.size ?? 0).toBe(0)
  })
})

describe('mobilePtyLog stripping and bounds', () => {
  it('strips CSI/OSC/OSC633/ISO-2022/C1/bidi sequences, resets mid-chunk ESC[2J, and enforces line/char caps', () => {
    const raw =
      '\x1b]633;P;Cwd=/repo\x07\x1b[32mPASS\x1b(B\x1b[0m \x9b31mred\u202e \x1b]0;title\x1b\\ok\r\n'
    expect(parsePtyLogChunk(raw)).toEqual({ cleared: false, text: 'PASS red ok\n' })

    const cleared = appendPtyLogChunk('old output\n', 'stale\x1b[2J\x1b[Hfresh replay\n')
    expect(cleared).toBe('fresh replay\n')

    const cappedLines = appendPtyLogChunk('', '1\n2\n3\n4\n5', 3, 1000)
    expect(cappedLines).toBe('3\n4\n5')

    const cappedChars = appendPtyLogChunk('', 'abcdefghij', 100, 4)
    expect(cappedChars).toBe('ghij')
  })

  it('carries split CSI, OSC, ST, C1, CR+LF, and >4 KiB discard sequences across chunks', () => {
    const parser = createPtyLogParser()
    let buf = ''
    buf = parser.append(buf, 'a\x1b[')
    buf = parser.append(buf, '32mPASS\x1b[0m\r')
    buf = parser.append(buf, '\nnext\x1b]0;title\x1b')
    buf = parser.append(buf, '\\ok\x9d633;D')
    buf = parser.append(buf, '\x07done')
    expect(buf).toBe('aPASS\nnextokdone')

    // Split clear-screen ESC[2 + J resets prior buffer
    buf = parser.append(buf, 'stale\x1b[2')
    buf = parser.append(buf, 'Jfresh')
    expect(buf).toBe('fresh')

    // Oversized (>4 KiB) unterminated OSC enters discard mode without leaking tail to text
    buf = parser.append(buf, `\x1b]0;${'x'.repeat(5000)}`)
    buf = parser.append(buf, 'still-hidden\x07visible')
    expect(buf).toBe('freshvisible')
  })
})

describe('MobilePreviewLogs lifecycle and control guard', () => {
  it('guards controlEnabled=false without calling pty.list or pty.attach', () => {
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: false })
    const list = vi.fn(async () => [])
    const attach = vi.fn(async () => 'p1')
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        pty: {
          list,
          attach,
          detach: vi.fn(),
          close: vi.fn(),
          onData: () => () => {},
          onExit: () => () => {},
        },
      },
    })

    render(() => <MobilePreviewLogs cwd="/repo" messages={[]} onBack={() => {}} />)
    expect(screen.getByText(/Terminal logs require control mode/i)).toBeTruthy()
    expect(list).not.toHaveBeenCalled()
    expect(attach).not.toHaveBeenCalled()
  })

  it('attaches alive workspace PTYs, renders stripped logs, and detaches (never closes) on switch and unmount', async () => {
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    const dataListeners = new Set<(p: PtyData) => void>()
    const exitListeners = new Set<(p: PtyExit) => void>()
    const attach = vi.fn(async (id: string) => id)
    const detach = vi.fn()
    const close = vi.fn()
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        pty: {
          list: vi.fn(async () => [
            {
              id: 'p-1',
              cwd: '/repo',
              cols: 80,
              rows: 24,
              createdAt: 1,
              alive: true,
              exitCode: null,
            },
            {
              id: 'p-2',
              cwd: '/repo',
              cols: 80,
              rows: 24,
              createdAt: 2,
              alive: true,
              exitCode: null,
            },
            {
              id: 'p-other',
              cwd: '/other',
              cols: 80,
              rows: 24,
              createdAt: 3,
              alive: true,
              exitCode: null,
            },
          ]),
          attach,
          detach,
          close,
          onData: (cb: (p: PtyData) => void) => {
            dataListeners.add(cb)
            return () => dataListeners.delete(cb)
          },
          onExit: (cb: (p: PtyExit) => void) => {
            exitListeners.add(cb)
            return () => exitListeners.delete(cb)
          },
        },
      },
    })

    const { unmount } = render(() => (
      <MobilePreviewLogs cwd="/repo" messages={[]} onBack={() => {}} />
    ))
    await vi.waitFor(() => expect(attach).toHaveBeenCalledWith('p-1'))

    for (const cb of dataListeners) {
      cb({ id: 'p-1', data: '\x1b[32mbuild ' })
      cb({ id: 'p-1', data: 'ok\x1b[0m\r\n' })
    }
    flush()
    expect(screen.getByLabelText('Read-only terminal log tail').textContent).toContain('build ok')

    // Dropped connection mid-OSC recovers cleanly when reconnect replay starts with ESC[2J ESC[H.
    for (const cb of dataListeners) {
      cb({ id: 'p-1', data: '\x1b]0;dropped-mid-osc' })
      cb({ id: 'p-1', data: '\x1b[2J\x1b[Hreplayed ok\r\n' })
    }
    flush()
    const afterReconnect = screen.getByLabelText('Read-only terminal log tail').textContent ?? ''
    expect(afterReconnect).toBe('replayed ok\n')

    // Unterminated escape before exit does not swallow synthetic exit banner.
    for (const cb of dataListeners) cb({ id: 'p-1', data: '\x1b[' })
    for (const cb of exitListeners) cb({ id: 'p-1', code: 0, disconnected: false })
    flush()
    expect(screen.getByLabelText('Read-only terminal log tail').textContent).toContain(
      '[Process exited]'
    )

    // Switching to Shell 2 detaches p-1 without ever calling close.
    fireEvent.click(screen.getByRole('button', { name: 'Shell 2' }))
    await vi.waitFor(() => expect(attach).toHaveBeenCalledWith('p-2'))
    expect(detach).toHaveBeenCalledWith('p-1')
    expect(close).not.toHaveBeenCalled()

    // Switching to Artifacts tab detaches p-2.
    fireEvent.click(screen.getByRole('button', { name: /Artifacts/ }))
    flush()
    expect(detach).toHaveBeenCalledWith('p-2')
    expect(close).not.toHaveBeenCalled()

    unmount()
    expect(close).not.toHaveBeenCalled()
  })
})
