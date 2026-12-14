// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MarkdownContent } from '../src/components/conversation/MarkdownContent'
import { BrowserTab } from '../src/components/browser/BrowserTab'
import {
  isLoopbackHttpUrl,
  OPEN_BROWSER_URL_EVENT,
  requestOpenInBrowserTab,
} from '../src/lib/localBrowserUrl'
import type { BrowserNavigateResult } from '../src/lib/ipc'

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', FakeResizeObserver)

describe('isLoopbackHttpUrl', () => {
  it('accepts localhost, *.localhost, 127.0.0.1 and ::1 over http(s)', () => {
    for (const url of [
      'http://localhost:3000',
      'https://localhost:5173/app?a=1#top',
      'http://app.localhost:8080',
      'http://127.0.0.1:4173',
      'http://[::1]:3000',
    ]) {
      expect(isLoopbackHttpUrl(url), url).toBe(true)
    }
  })

  it('rejects external hosts, lookalikes, credentials and non-http schemes', () => {
    for (const url of [
      'https://example.com',
      'https://localhost.evil.com',
      'http://user:pass@localhost:3000',
      'http://127.0.0.2:3000',
      'http://0.0.0.0:3000',
      'file:///etc/hosts',
      'javascript:alert(1)',
      'data:text/html,hi',
      'not-a-url',
    ]) {
      expect(isLoopbackHttpUrl(url), url).toBe(false)
    }
  })
})

describe('requestOpenInBrowserTab', () => {
  it('returns false when no listener handles the event', () => {
    expect(requestOpenInBrowserTab('http://localhost:3000')).toBe(false)
  })

  it('returns true when a listener prevents default', () => {
    const handler = (e: Event) => e.preventDefault()
    document.addEventListener(OPEN_BROWSER_URL_EVENT, handler)
    try {
      expect(requestOpenInBrowserTab('http://localhost:3000')).toBe(true)
    } finally {
      document.removeEventListener(OPEN_BROWSER_URL_EVENT, handler)
    }
  })
})

describe('MarkdownContent link routing', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  const renderMarkdown = (text: string) => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(() => <MarkdownContent text={text} />, container)
    flush()
    return container
  }

  const withOpenExternal = () => {
    const openExternal = vi.fn()
    const originalOpenPi = window.openpi
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: { ...originalOpenPi, openExternal },
    })
    return {
      openExternal,
      restore: () =>
        Object.defineProperty(window, 'openpi', {
          configurable: true,
          writable: true,
          value: originalOpenPi,
        }),
    }
  }

  const clickLink = (container: HTMLElement) => {
    const link = container.querySelector('a[href]')
    expect(link).toBeTruthy()
    link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }

  it('routes a loopback link to the Browser tab event when a listener handles it', () => {
    const { openExternal, restore } = withOpenExternal()
    const received: string[] = []
    const handler = (e: Event) => {
      e.preventDefault()
      if (e instanceof CustomEvent && typeof e.detail === 'string') received.push(e.detail)
    }
    document.addEventListener(OPEN_BROWSER_URL_EVENT, handler)
    try {
      const container = renderMarkdown('[demo](http://localhost:3000/demo)')
      clickLink(container)
      expect(received).toEqual(['http://localhost:3000/demo'])
      expect(openExternal).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener(OPEN_BROWSER_URL_EVENT, handler)
      restore()
    }
  })

  it('falls back to openExternal for a loopback link nobody handles', () => {
    const { openExternal, restore } = withOpenExternal()
    try {
      const container = renderMarkdown('[demo](http://localhost:3000/demo)')
      clickLink(container)
      expect(openExternal).toHaveBeenCalledWith('http://localhost:3000/demo')
    } finally {
      restore()
    }
  })

  it('never dispatches the Browser event for external links', () => {
    const { openExternal, restore } = withOpenExternal()
    const received: string[] = []
    const handler = (e: Event) => {
      e.preventDefault()
      if (e instanceof CustomEvent && typeof e.detail === 'string') received.push(e.detail)
    }
    document.addEventListener(OPEN_BROWSER_URL_EVENT, handler)
    try {
      const container = renderMarkdown('[repo](https://github.com/foo/bar)')
      clickLink(container)
      expect(received).toEqual([])
      expect(openExternal).toHaveBeenCalledWith('https://github.com/foo/bar')
    } finally {
      document.removeEventListener(OPEN_BROWSER_URL_EVENT, handler)
      restore()
    }
  })
})

describe('BrowserTab pendingUrl navigation', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  const setupBrowser = (navigateResult: BrowserNavigateResult = { type: 'ok' }) => {
    const navigateCalls: string[] = []
    const browser = {
      onBrowserState: () => () => {},
      onBrowserPickState: () => () => {},
      onBrowserAgentState: () => () => {},
      browserAgentGetState: async () => ({ type: 'idle' as const }),
      browserNavigate: async (url: string) => {
        navigateCalls.push(url)
        return navigateResult
      },
      browserPickStart: async () => ({ type: 'ok' as const }),
      browserPickCancel: async () => undefined,
      browserClose: async () => undefined,
      browserSetBounds: async () => undefined,
    }
    const originalOpenPi = window.openpi
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: { ...originalOpenPi, browser },
    })
    return {
      navigateCalls,
      restore: () =>
        Object.defineProperty(window, 'openpi', {
          configurable: true,
          writable: true,
          value: originalOpenPi,
        }),
    }
  }

  const mountTab = (
    pendingUrl: () => { url: string; nonce: number } | null,
    onConsumePendingUrl: (nonce: number) => void
  ) => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    const dispose = createRoot((d) => {
      render(
        () => (
          <BrowserTab
            active={() => true}
            pendingUrl={pendingUrl}
            onConsumePendingUrl={onConsumePendingUrl}
          />
        ),
        container
      )
      return d
    })
    flush()
    return { container, dispose }
  }

  it('navigates an initial pendingUrl once and consumes it by nonce', async () => {
    const { navigateCalls, restore } = setupBrowser()
    try {
      const consumed: number[] = []
      const { dispose } = mountTab(
        () => ({ url: 'http://localhost:3000', nonce: 7 }),
        (nonce) => consumed.push(nonce)
      )
      flush()
      await Promise.resolve()
      expect(navigateCalls).toEqual(['http://localhost:3000'])
      expect(consumed).toEqual([7])
      dispose()
    } finally {
      restore()
    }
  })

  it('re-navigates the same url when the nonce changes', async () => {
    const { navigateCalls, restore } = setupBrowser()
    try {
      const consumed: number[] = []
      const [pending, setPending] = createSignal<{ url: string; nonce: number } | null>({
        url: 'http://localhost:3000',
        nonce: 1,
      })
      const { dispose } = mountTab(pending, (nonce) => consumed.push(nonce))
      flush()
      await Promise.resolve()
      setPending({ url: 'http://localhost:3000', nonce: 2 })
      flush()
      await Promise.resolve()
      expect(navigateCalls).toEqual(['http://localhost:3000', 'http://localhost:3000'])
      expect(consumed).toEqual([1, 2])
      dispose()
    } finally {
      restore()
    }
  })

  it('surfaces a blocked verdict in the toolbar', async () => {
    const { restore } = setupBrowser({
      type: 'blocked',
      reason: 'Agent is controlling the browser.',
    })
    try {
      const { container, dispose } = mountTab(
        () => ({ url: 'http://localhost:3000', nonce: 1 }),
        () => {}
      )
      flush()
      await Promise.resolve()
      await Promise.resolve()
      flush()
      expect(container.textContent).toContain('Agent is controlling the browser.')
      dispose()
    } finally {
      restore()
    }
  })
})
