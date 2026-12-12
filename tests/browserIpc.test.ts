import { describe, expect, it, vi } from 'vitest'
import { registerBrowserIpc } from '../electron/ipc/browser'
import { browserSetBoundsSchema, browserNavigateRequestSchema, IPC } from '../src/lib/ipc'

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

  it('rejects empty and overlong urls', () => {
    expect(() => browserNavigateRequestSchema.parse({ url: '' })).toThrow()
    expect(() => browserNavigateRequestSchema.parse({ url: 'x'.repeat(2049) })).toThrow()
  })
})

describe('browser IPC handlers', () => {
  function harness(
    navigate: (url: string) => { type: 'ok'; url: string } | { type: 'blocked'; reason: string }
  ) {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    // SAFETY: minimal IpcMain-shaped fake capturing handle/on registrations.
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
      on: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
    } as never
    const controller = {
      navigate: vi.fn(navigate),
      history: vi.fn(),
      setBounds: vi.fn(),
      setDevice: vi.fn(),
      toggleDevTools: vi.fn(),
      close: vi.fn(),
      exists: () => true,
      webContents: () => null,
    }
    registerBrowserIpc({
      ipcMain,
      getMainWindow: () => null,
      getController: () => controller,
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

  it('BROWSER_SET_BOUNDS rejects float bounds', async () => {
    const { handlers, controller } = harness(vi.fn())
    const handler = handlers.get(IPC.BROWSER_SET_BOUNDS)
    handler?.({}, { x: 0.5, y: 0, width: 10, height: 10, visible: true })
    expect(controller.setBounds).not.toHaveBeenCalled()
  })
})
