import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const callOrder: string[] = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const openExternal = vi.fn(async () => undefined)
  const cookiesSet = vi.fn(async () => {
    callOrder.push('cookies.set')
  })
  const cookiesRemove = vi.fn(async () => undefined)
  const fromPartition = vi.fn(() => ({
    cookies: { set: cookiesSet, remove: cookiesRemove },
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
  }))
  const stopProxy = vi.fn(async () => undefined)
  const startDaemonAttachProxy = vi.fn(async () => ({
    origin: 'http://127.0.0.1:41234',
    port: 41234,
    proxyCookieName: '__openpi_proxy',
    proxySecret: 'proxy-secret-value',
    stop: stopProxy,
  }))
  let windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null
  const mockWc = {
    setWebRTCIPHandlingPolicy: vi.fn(),
    setWindowOpenHandler: vi.fn((fn: (details: { url: string }) => { action: string }) => {
      windowOpenHandler = fn
    }),
    on: vi.fn(),
    session: {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    },
  }
  const BrowserWindow = vi.fn(function (this: unknown) {
    callOrder.push('BrowserWindow')
    return {
      webContents: mockWc,
      isDestroyed: () => false,
      focus: vi.fn(),
      maximize: vi.fn(),
      setFullScreen: vi.fn(),
      on: vi.fn(),
      loadURL: vi.fn(async () => undefined),
    }
  })
  return {
    callOrder,
    handlers,
    openExternal,
    cookiesSet,
    cookiesRemove,
    fromPartition,
    stopProxy,
    startDaemonAttachProxy,
    BrowserWindow,
    getWindowOpenHandler: () => windowOpenHandler,
  }
})

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: state.BrowserWindow,
  ipcMain: {
    handle: vi.fn((ch: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(ch, fn)),
    removeHandler: vi.fn((ch: string) => state.handlers.delete(ch)),
  },
  safeStorage: { isAsyncEncryptionAvailable: vi.fn(async () => false) },
  session: { fromPartition: state.fromPartition },
  shell: { openExternal: state.openExternal },
}))
vi.mock('../electron/services/daemonAttachProxy', () => ({
  startDaemonAttachProxy: state.startDaemonAttachProxy,
}))
vi.mock('../electron/services/windowHost', () => ({ buildAppMenu: vi.fn() }))
vi.mock('../electron/services/windowState', () => ({
  loadWindowState: () => ({ width: 1200, height: 800, isMaximized: false, isFullScreen: false }),
  attachWindowStateSaver: vi.fn(),
}))

import { startElectronAttachMode } from '../electron/services/daemonAttachWindow'

afterEach(() => {
  state.callOrder.length = 0
  state.handlers.clear()
  vi.clearAllMocks()
})

describe('startElectronAttachMode', () => {
  it('sets ephemeral HttpOnly SameSite=Strict proxy cookie before window creation, gates external links, and cleans up on stop', async () => {
    const fakeApp = {
      getPath: () => '/tmp/openpi-ud',
      dock: { setIcon: vi.fn() },
    } as unknown as Parameters<typeof startElectronAttachMode>[0]['app']

    const started = await startElectronAttachMode({
      app: fakeApp,
      currentDir: '/tmp/out/main',
      target: {
        kind: 'unix',
        socketPath: '/tmp/openpi.sock',
        tokenPath: '/tmp/local-attach.token',
        targetKey: 'unix:/tmp/openpi.sock',
      },
    })

    expect(state.fromPartition).toHaveBeenCalledWith('openpi-attach')
    expect(state.callOrder).toEqual(['cookies.set', 'BrowserWindow'])
    expect(state.cookiesSet).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:41234',
      name: '__openpi_proxy',
      value: 'proxy-secret-value',
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
    })

    const handler = state.getWindowOpenHandler()
    expect(handler?.({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' })
    expect(state.openExternal).toHaveBeenCalledWith('https://example.com/docs')
    for (const badUrl of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://github.com@evil.example/',
      'http://user:pass@example.com/',
    ]) {
      expect(handler?.({ url: badUrl })).toEqual({ action: 'deny' })
    }
    expect(state.openExternal).toHaveBeenCalledTimes(1)

    await started.stop()
    expect(state.cookiesRemove).toHaveBeenCalledWith('http://127.0.0.1:41234', '__openpi_proxy')
    expect(state.stopProxy).toHaveBeenCalledTimes(1)
    expect(state.handlers.size).toBe(0)
  })

  it('stops proxy if cookies.set fails during attach startup', async () => {
    state.cookiesSet.mockRejectedValueOnce(new Error('cookie failure'))
    const fakeApp = {
      getPath: () => '/tmp/openpi-ud',
      dock: { setIcon: vi.fn() },
    } as unknown as Parameters<typeof startElectronAttachMode>[0]['app']

    await expect(
      startElectronAttachMode({
        app: fakeApp,
        currentDir: '/tmp/out/main',
        target: {
          kind: 'unix',
          socketPath: '/tmp/openpi.sock',
          tokenPath: '/tmp/local-attach.token',
          targetKey: 'unix:/tmp/openpi.sock',
        },
      })
    ).rejects.toThrow('cookie failure')
    expect(state.stopProxy).toHaveBeenCalledTimes(1)
    expect(state.cookiesRemove).toHaveBeenCalledWith('http://127.0.0.1:41234', '__openpi_proxy')
  })
})
