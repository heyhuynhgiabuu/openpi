import { describe, expect, it, vi } from 'vitest'
import { registerBrowserIpc } from '../electron/ipc/browser'
import {
  browserCaptureResultSchema,
  browserConsoleErrorsResultSchema,
  browserNavigateRequestSchema,
  browserPickResultSchema,
  browserSetBoundsSchema,
  browserStateSchema,
  IPC,
} from '../src/lib/ipc'
import type { CapturableWebContents } from '../electron/services/browser/capturePage'
import type { BrowserViewController } from '../electron/services/browser/browserView'
import type { BrowserWindow } from 'electron'

describe('browser IPC schemas', () => {
  it.each([
    { x: 1.5, y: 0, width: 100, height: 100, visible: true },
    { x: -1, y: 0, width: 100, height: 100, visible: true },
    { x: 0, y: 0, width: 16385, height: 100, visible: true },
    { x: 0, y: 0, width: 100, height: 100 },
  ])('rejects malformed bounds %o', (bounds) => {
    expect(() => browserSetBoundsSchema.parse(bounds)).toThrow()
  })

  it('accepts valid bounds', () => {
    expect(
      browserSetBoundsSchema.parse({ x: 0, y: 40, width: 1200, height: 700, visible: true })
    ).toEqual({ x: 0, y: 40, width: 1200, height: 700, visible: true })
  })

  it('accepts picked and cancelled pick results, rejects malformed ones', () => {
    expect(
      browserPickResultSchema.parse({
        type: 'picked',
        element: {
          url: 'http://x.test/',
          title: 'T',
          selector: 'button#go',
          tag: 'button',
          html: '<button/>',
          rect: { x: 1, y: 2, width: 3, height: 4 },
        },
      }).type
    ).toBe('picked')
    expect(browserPickResultSchema.parse({ type: 'cancelled' }).type).toBe('cancelled')
    expect(() => browserPickResultSchema.parse({ type: 'picked' })).toThrow()
    expect(() =>
      browserPickResultSchema.parse({
        type: 'picked',
        element: { url: 'u', title: 't', selector: 's', tag: 'b', html: 'x'.repeat(8301) },
      })
    ).toThrow()
  })

  it('rejects empty and overlong urls', () => {
    expect(() => browserNavigateRequestSchema.parse({ url: '' })).toThrow()
    expect(() => browserNavigateRequestSchema.parse({ url: 'x'.repeat(2049) })).toThrow()
  })

  it('accepts a selection pick result and rejects oversized ones', () => {
    const parsed = browserPickResultSchema.parse({
      type: 'selection',
      text: 'some text',
      url: 'http://x.test/',
      title: 'T',
    })
    expect(parsed.type).toBe('selection')
    expect(() =>
      browserPickResultSchema.parse({
        type: 'selection',
        text: 'x'.repeat(8193),
        url: 'u',
        title: 't',
      })
    ).toThrow()
    expect(() =>
      browserPickResultSchema.parse({ type: 'selection', text: 'x', title: 't' })
    ).toThrow()
  })

  it('requires consoleErrorCount on browser state', () => {
    const state = browserStateSchema.parse({
      url: 'u',
      title: 't',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      consoleErrorCount: 3,
    })
    expect(state.consoleErrorCount).toBe(3)
    expect(() =>
      browserStateSchema.parse({
        url: 'u',
        title: 't',
        loading: false,
        canGoBack: false,
        canGoForward: false,
      })
    ).toThrow()
  })
})

function fakeController(navigate: BrowserViewController['navigate']): BrowserViewController {
  return {
    navigate: vi.fn(navigate),
    history: vi.fn(),
    setBounds: vi.fn(),
    setDevice: vi.fn(),
    setMuted: vi.fn(),
    toggleDevTools: vi.fn(() => ({ type: 'ok' }) as const),
    pickStart: vi.fn(async () => ({ type: 'ok' }) as const),
    pickCancel: vi.fn(),
    close: vi.fn(),
    exists: () => true,
    webContents: () => null,
    consoleErrors: () => [],
    cdp: () => {
      throw new Error('no cdp in this fake')
    },
  }
}

function fakeWindow(): BrowserWindow {
  // SAFETY: minimal BrowserWindow-shaped fake — isDestroyed + identity only.
  return { isDestroyed: () => false } as never
}

describe('browser IPC handlers', () => {
  function harness(
    navigate: BrowserViewController['navigate'],
    options?: { getCapturableWebContents?: () => CapturableWebContents | null }
  ) {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    // SAFETY: minimal IpcMain-shaped fake capturing handle/on registrations.
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
      on: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
    } as never
    const controller = fakeController(navigate)
    registerBrowserIpc({
      ipcMain,
      getMainWindow: () => null,
      getController: () => controller,
      getCapturableWebContents: options?.getCapturableWebContents,
    })
    return { handlers, controller }
  }

  it('BROWSER_NAVIGATE surfaces a blocked verdict without touching the view', async () => {
    const navigate = vi.fn(() => ({
      type: 'blocked' as const,
      reason: 'Protocol file: is not allowed.',
    }))
    const { handlers } = harness(navigate)
    const handler = handlers.get(IPC.BROWSER_NAVIGATE)
    const result = await handler?.({}, { url: 'file:///etc/hosts' })
    expect(result).toEqual({ type: 'blocked', reason: 'Protocol file: is not allowed.' })
    expect(navigate).toHaveBeenCalledWith('file:///etc/hosts')
  })

  it('BROWSER_NAVIGATE rejects overlong urls before reaching the controller', async () => {
    const navigate = vi.fn(() => ({ type: 'ok' as const, url: 'https://x/' }))
    const { handlers } = harness(navigate)
    const handler = handlers.get(IPC.BROWSER_NAVIGATE)
    await expect(handler?.({}, { url: 'x'.repeat(2049) })).rejects.toThrow()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('BROWSER_CONSOLE_ERRORS returns the ring snapshot', async () => {
    const { handlers, controller } = harness(vi.fn())
    controller.consoleErrors = () => [{ level: 'error', text: 'boom', location: 'http://x/a.js:3' }]
    const handler = handlers.get(IPC.BROWSER_CONSOLE_ERRORS)
    const result = await handler?.({})
    expect(browserConsoleErrorsResultSchema.parse(result).entries[0]?.text).toBe('boom')
  })

  it('BROWSER_SET_BOUNDS rejects float bounds', async () => {
    const { handlers, controller } = harness(vi.fn())
    const handler = handlers.get(IPC.BROWSER_SET_BOUNDS)
    handler?.({}, { x: 0.5, y: 0, width: 10, height: 10, visible: true })
    expect(controller.setBounds).not.toHaveBeenCalled()
  })

  it('rebuilds the controller when the main window changes or is destroyed', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    // SAFETY: minimal IpcMain-shaped fake.
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
      on: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
    } as never
    const winA = fakeWindow()
    const winB = fakeWindow()
    let currentWin: BrowserWindow | null = winA
    const made: BrowserViewController[] = []
    registerBrowserIpc({
      ipcMain,
      getMainWindow: () => currentWin,
      createController: (_win) => {
        const controller = fakeController(() => ({ type: 'ok', url: 'https://x/' }))
        made.push(controller)
        return controller
      },
    })
    const navigate = handlers.get(IPC.BROWSER_NAVIGATE)

    await navigate?.({}, { url: 'https://a.example' })
    expect(made).toHaveLength(1)

    // Same window reused — no rebuild.
    await navigate?.({}, { url: 'https://a.example/2' })
    expect(made).toHaveLength(1)

    // Window replaced (macOS close-and-reactivate) → new controller.
    currentWin = winB
    await navigate?.({}, { url: 'https://b.example' })
    expect(made).toHaveLength(2)

    // Cached window destroyed → rebuild even if identity is unchanged.
    let destroyed = false
    // SAFETY: minimal BrowserWindow-shaped fake.
    const winC = { isDestroyed: () => destroyed } as never as BrowserWindow
    currentWin = winC
    await navigate?.({}, { url: 'https://c.example' })
    expect(made).toHaveLength(3)
    destroyed = true
    await navigate?.({}, { url: 'https://c.example/2' })
    expect(made).toHaveLength(4)
  })
  it('routes pick start/cancel through the controller and validates the result', async () => {
    const { handlers, controller } = harness(() => ({ type: 'ok', url: 'https://x.test/' }))
    expect(await handlers.get(IPC.BROWSER_PICK_START)?.()).toEqual({ type: 'ok' })
    expect(controller.pickStart).toHaveBeenCalled()
    await handlers.get(IPC.BROWSER_PICK_CANCEL)?.()
    expect(controller.pickCancel).toHaveBeenCalled()

    // SAFETY: narrowing the mock surface to override the pick result.
    ;(controller.pickStart as ReturnType<typeof vi.fn>).mockResolvedValue({
      type: 'nope',
    })
    await expect(handlers.get(IPC.BROWSER_PICK_START)?.()).rejects.toThrow()
  })

  it('BROWSER_CAPTURE blocks when no view is open', async () => {
    const { handlers } = harness(vi.fn())
    const result = await handlers.get(IPC.BROWSER_CAPTURE)?.({})
    expect(browserCaptureResultSchema.parse(result)).toEqual({
      type: 'blocked',
      reason: 'No page is open to capture.',
    })
  })

  it('BROWSER_CAPTURE returns a schema-valid screenshot when a page is open', async () => {
    const png = Buffer.from('png-bytes')
    const capturable: CapturableWebContents = {
      isDestroyed: () => false,
      getTitle: () => 'Example Domain',
      getURL: () => 'https://example.com/',
      capturePage: async () => ({ isEmpty: () => false, toPNG: () => png }),
    }
    const { handlers } = harness(vi.fn(), { getCapturableWebContents: () => capturable })
    const result = await handlers.get(IPC.BROWSER_CAPTURE)?.({})
    expect(browserCaptureResultSchema.parse(result)).toEqual({
      type: 'ok',
      data: png.toString('base64'),
      mimeType: 'image/png',
      name: 'Example Domain.png',
    })
  })
})
