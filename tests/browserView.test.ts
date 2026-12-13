import { describe, expect, it, vi } from 'vitest'

interface FakeView {
  bounds: { x: number; y: number; width: number; height: number } | null
  visible: boolean | null
  setBounds: (b: { x: number; y: number; width: number; height: number }) => void
  setVisible: (v: boolean) => void
  webContents: {
    on: (event: string, fn: (...args: unknown[]) => void) => void
    getURL: () => string
    getTitle: () => string
    isLoading: () => boolean
    navigationHistory: { canGoBack: () => boolean; canGoForward: () => boolean }
    loadURL: (url: string) => Promise<void>
    setWindowOpenHandler: (fn: unknown) => void
    setWebRTCIPHandlingPolicy: (policy: string) => void
    close: () => void
    isDestroyed: () => boolean
  }
}

const createdViews: FakeView[] = []

vi.mock('electron', () => ({
  app: {
    on: () => undefined,
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      setDevicePermissionHandler: () => undefined,
      on: () => undefined,
      webRequest: { onBeforeRequest: () => undefined },
    }),
  },
  WebContentsView: class {
    webContents: FakeView['webContents']
    bounds: FakeView['bounds'] = null
    visible: FakeView['visible'] = null
    constructor() {
      this.webContents = {
        on: () => undefined,
        getURL: () => '',
        getTitle: () => '',
        isLoading: () => false,
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        loadURL: vi.fn().mockResolvedValue(undefined),
        setWindowOpenHandler: () => undefined,
        setWebRTCIPHandlingPolicy: () => undefined,
        close: () => undefined,
        isDestroyed: () => false,
      }
      createdViews.push(this as unknown as FakeView)
    }
    setBounds(b: FakeView['bounds']) {
      this.bounds = b
    }
    setVisible(v: boolean) {
      this.visible = v
    }
  },
}))

import {
  closeBrowserViewForRenderer,
  createBrowserViewController,
} from '../electron/services/browser/browserView'
import type { BrowserWindow } from 'electron'

let nextRendererId = 1

function fakeWindow(zoom = 1): BrowserWindow {
  // SAFETY: offset screen-space content bounds + real size — mirrors a macOS
  // window at position (1440, 300). isDestroyed/on/send are stubs.
  return {
    getContentBounds: () => ({ x: 1440, y: 332, width: 1280, height: 800 }),
    getContentSize: () => [1280, 800],
    webContents: { id: nextRendererId++, getZoomFactor: () => zoom, send: vi.fn() },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    isDestroyed: () => false,
    on: () => undefined,
  } as never
}

describe('createBrowserViewController bounds', () => {
  it('clamps window-relative bounds against content size, not screen bounds', () => {
    const win = fakeWindow()
    const controller = createBrowserViewController(win)
    controller.setBounds({ x: 60, y: 40, width: 800, height: 600, visible: true })
    controller.navigate('https://example.com') // lazily creates + attaches
    const view = createdViews.at(-1)
    expect(view?.bounds).toEqual({ x: 60, y: 40, width: 800, height: 600 })
    expect(view?.visible).toBe(true)
  })

  it('clamps an oversized rect to the content size at origin', () => {
    const win = fakeWindow()
    const controller = createBrowserViewController(win)
    controller.setBounds({ x: 1100, y: 700, width: 1400, height: 900, visible: true })
    controller.navigate('https://example.com')
    const view = createdViews.at(-1)
    expect(view?.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
  })

  it('scales and clamps bounds by the main renderer zoom factor', () => {
    const win = fakeWindow(1.5)
    const controller = createBrowserViewController(win)
    controller.setBounds({ x: 40, y: 20, width: 860, height: 400, visible: true })
    controller.navigate('https://example.com')
    const view = createdViews.at(-1)
    // Scaled: {60,30,1290,600}; width clamps to 1280 and x to 0, y stays 30.
    expect(view?.bounds).toEqual({ x: 0, y: 30, width: 1280, height: 600 })
  })

  it("closeBrowserViewForRenderer closes only that renderer's view", () => {
    const win = fakeWindow()
    const other = fakeWindow()
    const controller = createBrowserViewController(win)
    const otherController = createBrowserViewController(other)
    for (const c of [controller, otherController]) {
      c.setBounds({ x: 0, y: 0, width: 100, height: 100, visible: true })
      c.navigate('https://example.com')
    }
    closeBrowserViewForRenderer(win.webContents.id)
    expect(controller.exists()).toBe(false)
    expect(otherController.exists()).toBe(true)
  })

  it('fires onViewClosed when the view is closed', () => {
    const onViewClosed = vi.fn()
    const win = fakeWindow()
    const controller = createBrowserViewController(win, { onViewClosed })
    // No view yet — closing early does not fire.
    controller.close()
    expect(onViewClosed).not.toHaveBeenCalled()
    controller.setBounds({ x: 0, y: 0, width: 100, height: 100, visible: true })
    controller.navigate('https://example.com')
    controller.close()
    expect(onViewClosed).toHaveBeenCalledTimes(1)
  })

  it('centers a device preset inside the available bounds', () => {
    const win = fakeWindow()
    const controller = createBrowserViewController(win)
    controller.setBounds({ x: 0, y: 0, width: 1280, height: 800, visible: true })
    controller.setDevice('mobile')
    controller.navigate('https://example.com')
    const view = createdViews.at(-1)
    expect(view?.bounds).toEqual({ x: 445, y: 0, width: 390, height: 800 })
  })
})
