import { afterEach, describe, expect, it, vi } from 'vitest'

interface FakeFrame {
  id: string
}

interface WillFrameNavigateDetails {
  preventDefault: () => void
  url: string
  isMainFrame: boolean
  frame: FakeFrame | null
  initiator: FakeFrame | null
}

interface BeforeRequestDetails {
  url: string
  resourceType: string
  frame?: FakeFrame | null
  webContents?: { mainFrame: FakeFrame }
  initiatorOrigin?: string
}

const {
  browserWindowMock,
  menuBuildMock,
  fakeWindow,
  navigationHandlers,
  popupHandler,
  windowHandlers,
  mainFrame,
  permissionCheckHandler,
  permissionRequestHandler,
  beforeRequestHandler,
} = vi.hoisted(() => {
  const navigationHandlers = new Map<string, (...args: never[]) => void>()
  const windowHandlers = new Map<string, () => void>()
  const popupHandler: { current?: (details: { url: string }) => { action: string } } = {}
  const permissionCheckHandler: {
    current?: (
      wc: unknown,
      permission: string,
      origin: string,
      details: { isMainFrame?: boolean; requestingUrl?: string }
    ) => boolean
  } = {}
  const permissionRequestHandler: {
    current?: (
      wc: unknown,
      permission: string,
      callback: (granted: boolean) => void,
      details: { isMainFrame?: boolean; requestingUrl: string }
    ) => void
  } = {}
  const beforeRequestHandler: {
    current?: (details: BeforeRequestDetails, callback: (res: { cancel: boolean }) => void) => void
  } = {}
  const mainFrame = { id: 'main-frame' }

  const webContents = {
    id: 42,
    mainFrame,
    on: vi.fn((event: string, handler: (...args: never[]) => void) => {
      navigationHandlers.set(event, handler)
    }),
    once: vi.fn(),
    send: vi.fn(),
    setWebRTCIPHandlingPolicy: vi.fn(),
    setWindowOpenHandler: vi.fn((handler: (details: { url: string }) => { action: string }) => {
      popupHandler.current = handler
    }),
    session: {
      setPermissionCheckHandler: vi.fn((handler: typeof permissionCheckHandler.current) => {
        permissionCheckHandler.current = handler
      }),
      setPermissionRequestHandler: vi.fn((handler: typeof permissionRequestHandler.current) => {
        permissionRequestHandler.current = handler
      }),
      webRequest: {
        onBeforeRequest: vi.fn((handler: typeof beforeRequestHandler.current) => {
          beforeRequestHandler.current = handler
        }),
      },
    },
  }
  const fakeWindow = {
    webContents,
    loadURL: vi.fn(),
    loadFile: vi.fn(),
    maximize: vi.fn(),
    setFullScreen: vi.fn(),
    on: vi.fn((event: string, handler: () => void) => {
      windowHandlers.set(event, handler)
    }),
  }
  return {
    browserWindowMock: vi.fn(function () {
      return fakeWindow
    }),
    menuBuildMock: vi.fn((template: unknown[]) => template),
    fakeWindow,
    navigationHandlers,
    windowHandlers,
    popupHandler,
    mainFrame,
    permissionCheckHandler,
    permissionRequestHandler,
    beforeRequestHandler,
  }
})

vi.mock('electron', () => ({
  BrowserWindow: browserWindowMock,
  Menu: {
    buildFromTemplate: menuBuildMock,
    setApplicationMenu: vi.fn(),
  },
  protocol: {
    handle: vi.fn(),
  },
}))

vi.mock('../electron/services/shellEnv', () => ({ appIconPath: () => '/icon.png' }))
vi.mock('../electron/services/windowState', () => ({
  attachWindowStateSaver: vi.fn(),
  loadWindowState: vi.fn(() => ({ width: 1280, height: 820 })),
}))

import {
  isActivePreviewUrl,
  resetPreviewSlotsForTests,
  setPreviewSlot,
} from '../electron/services/previewProtocol'
import { createMainWindow } from '../electron/services/windowHost'

function makeWindow(onClosed = vi.fn()) {
  process.env.ELECTRON_RENDERER_URL = 'http://127.0.0.1:5173/'
  return createMainWindow({
    currentDir: '/app/main',
    getPtyHost: vi.fn(),
    getSessionIndex: () => null,
    onWindowReady: vi.fn(),
    showDeferredWorkspace: vi.fn(),
    refreshSessionIndex: vi.fn(),
    onClosed,
  })
}

describe('main window navigation and preview security policy', () => {
  const previousRendererUrl = process.env.ELECTRON_RENDERER_URL

  afterEach(() => {
    navigationHandlers.clear()
    windowHandlers.clear()
    popupHandler.current = undefined
    permissionCheckHandler.current = undefined
    permissionRequestHandler.current = undefined
    beforeRequestHandler.current = undefined
    resetPreviewSlotsForTests()
    vi.clearAllMocks()
    if (previousRendererUrl === undefined) delete process.env.ELECTRON_RENDERER_URL
    else process.env.ELECTRON_RENDERER_URL = previousRendererUrl
  })

  it('denies popups and navigation away from the configured renderer URL', () => {
    makeWindow()

    expect(popupHandler.current?.({ url: 'https://attacker.example' })).toEqual({ action: 'deny' })
    const navigate = navigationHandlers.get('will-navigate') as
      | ((event: { preventDefault: () => void }, url: string) => void)
      | undefined
    if (!navigate) throw new Error('Expected will-navigate handler')
    const externalEvent = { preventDefault: vi.fn() }
    navigate(externalEvent, 'https://attacker.example')
    expect(externalEvent.preventDefault).toHaveBeenCalledOnce()

    const appEvent = { preventDefault: vi.fn() }
    navigate(appEvent, 'http://127.0.0.1:5173/settings')
    expect(appEvent.preventDefault).not.toHaveBeenCalled()
    expect(fakeWindow.loadURL).toHaveBeenCalledWith('http://127.0.0.1:5173/')
    expect(fakeWindow.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith(
      'disable_non_proxied_udp'
    )
    const template = menuBuildMock.mock.calls[0]?.[0] as
      | Array<{ label?: string; submenu?: Array<{ label?: string; accelerator?: string }> }>
      | undefined
    const editMenu = template?.find((item) => item.label === 'Edit')
    expect(
      editMenu?.submenu?.some((item) => item.label === 'Find' && item.accelerator === 'CmdOrCtrl+F')
    ).toBe(true)
  })

  it('allows parent-initiated active preview subframe navigation and blocks self/external navigation', () => {
    makeWindow()
    const slot = setPreviewSlot('<h1>Hi</h1>', 42)
    const frameNav = navigationHandlers.get('will-frame-navigate') as
      | ((details: WillFrameNavigateDetails) => void)
      | undefined
    if (!frameNav) throw new Error('Expected will-frame-navigate handler')

    const childFrame: FakeFrame = { id: 'child-frame' }
    const checkNav = (url: string, initiator: FakeFrame | null, shouldBlock: boolean) => {
      const ev = { preventDefault: vi.fn(), url, isMainFrame: false, frame: childFrame, initiator }
      frameNav(ev)
      if (shouldBlock) expect(ev.preventDefault).toHaveBeenCalledOnce()
      else expect(ev.preventDefault).not.toHaveBeenCalled()
    }

    checkNav(slot.url, mainFrame, false)
    checkNav(slot.url, childFrame, true)
    checkNav('openpi-preview://00000000-0000-4000-8000-000000000000/', mainFrame, true)
    checkNav('https://evil.example/', mainFrame, true)
  })

  it('denies all subframe permissions and cancels non-data/blob subframe network requests', () => {
    makeWindow()
    const check = permissionCheckHandler.current
    const req = permissionRequestHandler.current
    const beforeReq = beforeRequestHandler.current
    if (!check || !req || !beforeReq) throw new Error('Expected session security handlers')

    expect(
      check(null, 'clipboard-sanitized-write', 'http://127.0.0.1:5173', { isMainFrame: true })
    ).toBe(true)
    expect(check(null, 'media', 'http://127.0.0.1:5173', { isMainFrame: true })).toBe(false)
    expect(check(null, 'clipboard-sanitized-write', 'null', { isMainFrame: false })).toBe(false)
    expect(
      check(null, 'clipboard-sanitized-write', 'openpi-preview://abc', { isMainFrame: true })
    ).toBe(false)

    const granted = vi.fn()
    req(null, 'geolocation', granted, {
      isMainFrame: false,
      requestingUrl: 'openpi-preview://abc/',
    })
    expect(granted).toHaveBeenCalledWith(false)

    const childFrame = { id: 'child-frame' }
    const cancelSpy = vi.fn()
    beforeReq(
      {
        url: 'http://127.0.0.1:9999/leak',
        resourceType: 'image',
        frame: childFrame,
        webContents: { mainFrame },
        initiatorOrigin: 'null',
      },
      cancelSpy
    )
    expect(cancelSpy).toHaveBeenCalledWith({ cancel: true })

    cancelSpy.mockClear()
    beforeReq(
      {
        url: 'data:image/png;base64,AAAA',
        resourceType: 'image',
        frame: childFrame,
        webContents: { mainFrame },
        initiatorOrigin: 'null',
      },
      cancelSpy
    )
    expect(cancelSpy).toHaveBeenCalledWith({ cancel: false })

    cancelSpy.mockClear()
    const activeSlot = setPreviewSlot('<p>ok</p>', 42)
    beforeReq(
      {
        url: activeSlot.url,
        resourceType: 'subFrame',
        frame: childFrame,
        webContents: { mainFrame },
      },
      cancelSpy
    )
    expect(cancelSpy).toHaveBeenCalledWith({ cancel: false })

    cancelSpy.mockClear()
    beforeReq(
      {
        url: 'http://127.0.0.1:9999/nav-escape',
        resourceType: 'subFrame',
        frame: childFrame,
        webContents: { mainFrame },
      },
      cancelSpy
    )
    expect(cancelSpy).toHaveBeenCalledWith({ cancel: true })
  })

  it('clears preview slots owned by the window when closed', () => {
    const onClosed = vi.fn()
    makeWindow(onClosed)
    const slot = setPreviewSlot('<p>bye</p>', 42)
    expect(isActivePreviewUrl(slot.url)).toBe(true)

    const closedHandler = windowHandlers.get('closed')
    if (!closedHandler) throw new Error('Expected closed handler')
    closedHandler()

    expect(isActivePreviewUrl(slot.url)).toBe(false)
    expect(onClosed).toHaveBeenCalledOnce()
  })
})
