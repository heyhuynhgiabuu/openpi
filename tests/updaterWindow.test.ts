import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '0.7.0' },
  shell: { openExternal: vi.fn() },
}))
vi.mock('electron-log', () => ({
  default: {
    transports: { file: { level: 'info' } },
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}))
vi.mock('electron-updater', () => ({
  autoUpdater: {
    logger: null,
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
      handlers.set(event, handler)
    ),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  },
}))

import { initAutoUpdater } from '../electron/services/updater'

function fakeWindow() {
  const send = vi.fn()
  // SAFETY: the updater only calls isDestroyed() and webContents.send().
  const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow
  return { win, send }
}

describe('initAutoUpdater window binding', () => {
  it('forwards status to whichever window is current, including one reopened later', () => {
    const first = fakeWindow()
    let current: BrowserWindow | null = first.win
    initAutoUpdater(() => current)

    handlers.get('checking-for-update')?.()
    expect(first.send).toHaveBeenCalledWith('openpi:app-update-status', expect.anything())

    const firstCalls = first.send.mock.calls.length
    current = null
    expect(() => handlers.get('checking-for-update')?.()).not.toThrow()

    const reopened = fakeWindow()
    current = reopened.win
    handlers.get('checking-for-update')?.()
    expect(reopened.send).toHaveBeenCalledWith(
      'openpi:app-update-status',
      expect.objectContaining({ state: 'checking' })
    )
    expect(first.send).toHaveBeenCalledTimes(firstCalls)
  })
})
