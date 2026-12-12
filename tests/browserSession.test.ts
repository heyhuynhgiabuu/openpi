import { describe, expect, it, vi } from 'vitest'
import {
  guardBrowserContents,
  guardBrowserSession,
} from '../electron/services/browser/browserSession'

interface FakeSession {
  setPermissionRequestHandler: ReturnType<typeof vi.fn>
  setPermissionCheckHandler: ReturnType<typeof vi.fn>
  setDevicePermissionHandler: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
}

function makeFakeSession(): FakeSession {
  return {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    on: vi.fn(),
  }
}

interface FakeContents {
  handlers: Record<string, (...args: unknown[]) => void>
  windowOpenHandler:
    | ((details: { url: string; referrer: { url: string } }) => { action: string })
    | null
  loadURL: ReturnType<typeof vi.fn>
  getURL: () => string
  isDestroyed: () => boolean
  on: (event: string, handler: (...args: unknown[]) => void) => void
  setWindowOpenHandler: (
    handler: (details: { url: string; referrer: { url: string } }) => { action: string }
  ) => void
}

function makeFakeContents(): FakeContents {
  const fake: FakeContents = {
    handlers: {},
    windowOpenHandler: null,
    loadURL: vi.fn().mockResolvedValue(undefined),
    getURL: () => 'https://page.example/',
    isDestroyed: () => false,
    on(event, handler) {
      this.handlers[event] = handler
    },
    setWindowOpenHandler(handler) {
      this.windowOpenHandler = handler
    },
  }
  return fake
}

describe('guardBrowserSession', () => {
  it('denies permission requests, permission checks, device permissions and downloads', () => {
    const fake = makeFakeSession()
    // SAFETY: minimal Session-shaped fake — real Electron types require a live app.
    guardBrowserSession(fake as never)
    const requestHandler = fake.setPermissionRequestHandler.mock.calls[0][0] as (
      wc: null,
      permission: string,
      callback: (allow: boolean) => void
    ) => void
    const cb = vi.fn()
    requestHandler(null, 'media', cb)
    expect(cb).toHaveBeenCalledWith(false)

    const checkHandler = fake.setPermissionCheckHandler.mock.calls[0][0] as () => boolean
    expect(checkHandler()).toBe(false)

    const deviceHandler = fake.setDevicePermissionHandler.mock.calls[0][0] as () => boolean
    expect(deviceHandler()).toBe(false)

    expect(fake.on).toHaveBeenCalledWith('will-download', expect.any(Function))
  })

  it('installs guards only once per session object', () => {
    const fake = makeFakeSession()
    // SAFETY: minimal Session-shaped fake.
    guardBrowserSession(fake as never)
    guardBrowserSession(fake as never)
    expect(fake.setPermissionRequestHandler).toHaveBeenCalledTimes(1)
  })
})

describe('guardBrowserContents', () => {
  it('rejects certificate errors', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const event = { preventDefault: vi.fn() }
    const callback = vi.fn()
    wc.handlers['certificate-error'](event, 'https://x', 'err', {}, callback)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(callback).toHaveBeenCalledWith(false)
  })

  it('rejects select-client-certificate', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const event = { preventDefault: vi.fn() }
    const callback = vi.fn()
    wc.handlers['select-client-certificate'](event, 'https://x', [], callback)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(callback).not.toHaveBeenCalled()
  })

  it('prevents will-prevent-unload so beforeunload cannot trap navigation', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const event = { preventDefault: vi.fn() }
    wc.handlers['will-prevent-unload'](event)
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('folds a top-level window.open (referrer matches current page) into the same view', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const response = wc.windowOpenHandler?.({
      url: 'https://example.com',
      referrer: { url: 'https://page.example/' },
    })
    expect(response).toEqual({ action: 'deny' })
    expect(wc.loadURL).toHaveBeenCalledWith('https://example.com/')
  })

  it('denies a frame-originated window.open without navigating the view', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const response = wc.windowOpenHandler?.({
      url: 'https://example.com',
      referrer: { url: 'https://ad-iframe.example/' },
    })
    expect(response).toEqual({ action: 'deny' })
    expect(wc.loadURL).not.toHaveBeenCalled()
  })

  it('denies window.open without loading for blocked URLs', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const response = wc.windowOpenHandler?.({
      url: 'file:///etc/hosts',
      referrer: { url: 'https://page.example/' },
    })
    expect(response).toEqual({ action: 'deny' })
    expect(wc.loadURL).not.toHaveBeenCalled()
  })

  it('prevents will-navigate to blocked URLs', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const event = { preventDefault: vi.fn(), url: 'file:///etc/hosts' }
    wc.handlers['will-navigate'](event)
    expect(event.preventDefault).toHaveBeenCalled()
  })
})
