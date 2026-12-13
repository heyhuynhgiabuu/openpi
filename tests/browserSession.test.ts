import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  guardBrowserApp,
  guardBrowserContents,
  guardBrowserSession,
  setBrowserAgentNavGuard,
} from '../electron/services/browser/browserSession'

afterEach(() => {
  setBrowserAgentNavGuard(null)
})

interface FakeSession {
  setPermissionRequestHandler: ReturnType<typeof vi.fn>
  setPermissionCheckHandler: ReturnType<typeof vi.fn>
  setDevicePermissionHandler: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
  webRequest: {
    onBeforeRequest: (
      listener:
        | ((
            details: { url: string; webContents?: unknown },
            callback: (response: { cancel?: boolean }) => void
          ) => void)
        | null
    ) => void
    beforeRequestListener:
      | ((
          details: { url: string; webContents?: unknown },
          callback: (response: { cancel?: boolean }) => void
        ) => void)
      | null
  }
}

function makeFakeSession(): FakeSession {
  return {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    on: vi.fn(),
    webRequest: {
      beforeRequestListener: null,
      onBeforeRequest(listener) {
        this.beforeRequestListener = listener
      },
    },
  }
}

interface FakeContents {
  handlers: Record<string, (...args: unknown[]) => void>
  windowOpenHandler:
    | ((details: { url: string; referrer: { url: string } }) => { action: string })
    | null
  loadURL: ReturnType<typeof vi.fn>
  getURL: () => string
  setWebRTCIPHandlingPolicy: ReturnType<typeof vi.fn>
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
    getURL: () => 'https://page.example/docs?a=1#frag',
    setWebRTCIPHandlingPolicy: vi.fn(),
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

  it('applies the same WebRTC IP handling policy as the main window', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    expect(wc.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
  })

  it('prevents will-prevent-unload so beforeunload cannot trap navigation', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const event = { preventDefault: vi.fn() }
    wc.handlers['will-prevent-unload'](event)
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('folds a same-origin window.open into the same view', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    // Current page URL carries a hash — origin comparison must ignore it.
    const response = wc.windowOpenHandler?.({
      url: 'https://page.example/other/deep',
      referrer: { url: 'https://page.example/docs?a=1#frag' },
    })
    expect(response).toEqual({ action: 'deny' })
    expect(wc.loadURL).toHaveBeenCalledWith('https://page.example/other/deep')
  })

  it('denies a cross-origin frame window.open without navigating the view', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const response = wc.windowOpenHandler?.({
      url: 'https://page.example/other',
      referrer: { url: 'https://ad-iframe.example/' },
    })
    expect(response).toEqual({ action: 'deny' })
    expect(wc.loadURL).not.toHaveBeenCalled()
  })

  it('denies window.open with an empty referrer (rel=noreferrer)', () => {
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const response = wc.windowOpenHandler?.({
      url: 'https://page.example/other',
      referrer: { url: '' },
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
      referrer: { url: 'https://page.example/docs' },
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

  it('prevents will-navigate when the agent nav guard blocks the origin', () => {
    setBrowserAgentNavGuard((url) =>
      url.startsWith('https://external.example')
        ? { type: 'block', reason: 'origin not allowed' }
        : { type: 'allow' }
    )
    const wc = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(wc as never)
    const blocked = { preventDefault: vi.fn(), url: 'https://external.example/secret' }
    wc.handlers['will-navigate'](blocked)
    expect(blocked.preventDefault).toHaveBeenCalled()
    const redirect = { preventDefault: vi.fn(), url: 'https://external.example/2' }
    wc.handlers['will-redirect'](redirect)
    expect(redirect.preventDefault).toHaveBeenCalled()
    const frame = { preventDefault: vi.fn(), url: 'https://external.example/3', isMainFrame: true }
    wc.handlers['will-frame-navigate'](frame)
    expect(frame.preventDefault).toHaveBeenCalled()
    // Allowed targets pass through to the normal user-navigation policy.
    const ok = { preventDefault: vi.fn(), url: 'http://127.0.0.1:3000/' }
    wc.handlers['will-navigate'](ok)
    expect(ok.preventDefault).not.toHaveBeenCalled()
  })
})

describe('guardBrowserSession webRequest', () => {
  it('cancels requests to non-allowlisted protocols in any frame', () => {
    const ses = makeFakeSession()
    // SAFETY: minimal Session-shaped fake.
    guardBrowserSession(ses as never)
    const listener = ses.webRequest.beforeRequestListener
    expect(listener).not.toBeNull()
    const responses: Array<{ cancel?: boolean }> = []
    const send = (url: string, webContents?: unknown) =>
      listener?.({ url, webContents }, (r) => responses.push(r))
    send('https://ok.example/page')
    send('http://127.0.0.1:3000/')
    send('ws://127.0.0.1:9/socket')
    send('data:image/png;base64,x')
    send('blob:https://ok.example/id')
    send('localfile:///?path=/etc/hosts')
    send('openpi-preview://x')
    send('file:///etc/hosts')
    send('chrome://gpu')
    send('not a url')
    send('devtools://devtools/bundled/inspector.html')
    // The DevTools front-end runs in the same partition but is not a guarded
    // guest — its devtools: requests pass.
    send('devtools://devtools/bundled/inspector.html', { foreign: true })
    // A guarded guest asking for devtools: is still denied.
    const guest = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(guest as never)
    send('devtools://devtools/bundled/inspector.html', guest)
    expect(responses).toEqual([
      {},
      {},
      {},
      {},
      {},
      { cancel: true },
      { cancel: true },
      { cancel: true },
      { cancel: true },
      { cancel: true },
      {},
      {},
      { cancel: true },
    ])
  })
})

describe('guardBrowserApp', () => {
  it('declines client certificates only for guarded browser guests', () => {
    const handlers = new Map<string, (...args: unknown[]) => void>()
    const fakeApp = {
      on: (event: string, handler: (...args: unknown[]) => void) => {
        handlers.set(event, handler)
      },
    }
    // SAFETY: minimal App-shaped fake.
    guardBrowserApp(fakeApp as never)
    const handler = handlers.get('select-client-certificate')
    expect(handler).toBeDefined()

    const guest = makeFakeContents()
    // SAFETY: minimal WebContents-shaped fake.
    guardBrowserContents(guest as never)
    const event = { preventDefault: vi.fn() }
    const callback = vi.fn()
    handler?.(event, guest, 'https://x', [], callback)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(callback).toHaveBeenCalledWith()

    // Non-browser webContents are untouched.
    const event2 = { preventDefault: vi.fn() }
    const callback2 = vi.fn()
    handler?.(event2, { foreign: true }, 'https://x', [], callback2)
    expect(event2.preventDefault).not.toHaveBeenCalled()
    expect(callback2).not.toHaveBeenCalled()
  })
})
