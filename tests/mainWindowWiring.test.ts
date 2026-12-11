import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DurableMainHost } from '../electron/session/durableMainHost'

const mocks = vi.hoisted(() => ({
  pty: { closeAll: vi.fn(), setSender: vi.fn() },
  window: null as unknown,
  resendActiveSessionReady: vi.fn(() => true),
}))

vi.mock('electron', () => ({}))
vi.mock('../electron/services/mainHosts', () => ({
  hasPtyHost: () => true,
  getPtyHost: async () => mocks.pty,
}))
vi.mock('../electron/services/windowHost', () => ({
  createMainWindow: () => mocks.window,
  isRendererDocumentUrl: (url: string) => url === 'app://renderer/',
}))
vi.mock('../electron/session/sessionHost', () => ({
  resendActiveSessionReady: mocks.resendActiveSessionReady,
  showDeferredWorkspace: vi.fn(),
  refreshSessionIndex: vi.fn(async () => undefined),
}))

import { openMainWindow } from '../electron/services/mainWindowWiring'
import {
  isActivePreviewUrl,
  resetPreviewSlotsForTests,
  setPreviewSlot,
} from '../electron/services/previewProtocol'

function fakeWindow(id: number) {
  const webContents = Object.assign(new EventEmitter(), { id, send: vi.fn() })
  return Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false })
}

afterEach(() => {
  resetPreviewSlotsForTests()
  vi.clearAllMocks()
})

describe('openMainWindow wiring', () => {
  it('releases PTYs, preview slots, and durable view subscriptions on renderer reload', async () => {
    const win = fakeWindow(42)
    mocks.window = win
    const cleanupSender = vi.fn(async () => undefined)
    let current: BrowserWindow | null = null
    openMainWindow({
      currentDir: '/app/main',
      getMainWindow: () => current,
      setMainWindow: (next) => {
        current = next
      },
      // SAFETY: wiring only calls cleanupSender and warmup on the durable host.
      getDurableMainHost: () => ({ cleanupSender }) as unknown as DurableMainHost,
      getSessionIndex: () => null,
    })
    expect(current).toBe(win)
    const slot = setPreviewSlot('<p>x</p>', 42)

    win.webContents.emit('did-start-navigation', {
      url: 'app://renderer/',
      isMainFrame: true,
      isSameDocument: false,
    })

    expect(cleanupSender).toHaveBeenCalledWith(42)
    expect(isActivePreviewUrl(slot.url)).toBe(false)
    await vi.waitFor(() => expect(mocks.pty.closeAll).toHaveBeenCalledOnce())
  })

  it('re-points the PTY sender and re-sends the session on each load', async () => {
    const win = fakeWindow(7)
    mocks.window = win
    openMainWindow({
      currentDir: '/app/main',
      getMainWindow: () => null,
      setMainWindow: vi.fn(),
      getDurableMainHost: () => null,
      getSessionIndex: () => null,
    })

    win.webContents.emit('did-finish-load')
    win.webContents.emit('did-finish-load')

    expect(mocks.resendActiveSessionReady).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(mocks.pty.setSender).toHaveBeenCalledTimes(2))
    expect(mocks.pty.setSender).toHaveBeenCalledWith(win.webContents)
  })
})
