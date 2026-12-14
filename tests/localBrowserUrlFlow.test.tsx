// @vitest-environment jsdom
import { createRoot, flush, Show } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MarkdownContent } from '../src/components/conversation/MarkdownContent'
import { BrowserTab } from '../src/components/browser/BrowserTab'
import { usePreviewTabs } from '../src/hooks/usePreviewTabs'
import { isBrowserTab } from '../src/lib/previewTabs'

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', FakeResizeObserver)

describe('loopback link → usePreviewTabs → BrowserTab flow', () => {
  const containers: HTMLElement[] = []
  const disposers: Array<() => void> = []
  const restorers: Array<() => void> = []
  afterEach(() => {
    disposers.splice(0).forEach((d) => d())
    restorers.splice(0).forEach((r) => r())
    containers.splice(0).forEach((el) => el.remove())
  })

  const setup = () => {
    const navigateCalls: string[] = []
    const openExternal = vi.fn()
    const browser = {
      onBrowserState: () => () => {},
      onBrowserPickState: () => () => {},
      onBrowserAgentState: () => () => {},
      browserAgentGetState: async () => ({ type: 'idle' as const }),
      browserNavigate: async (url: string) => {
        navigateCalls.push(url)
        return { type: 'ok' as const }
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
      value: { ...originalOpenPi, browser, openExternal },
    })

    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    const { tabs, dispose } = createRoot((d) => {
      const previewTabs = usePreviewTabs()
      render(
        () => (
          <>
            <MarkdownContent text="[demo](http://localhost:3000/demo)" />
            <Show
              when={
                previewTabs.openFiles().length > 0 &&
                isBrowserTab(previewTabs.openFiles()[previewTabs.activeFileIdx()])
              }
            >
              <BrowserTab
                active={() => true}
                pendingUrl={previewTabs.pendingBrowserUrl}
                onConsumePendingUrl={previewTabs.consumePendingBrowserUrl}
              />
            </Show>
          </>
        ),
        container
      )
      return { tabs: previewTabs, dispose: d }
    })
    disposers.push(dispose)
    flush()

    const click = () => {
      container
        .querySelector('a[href]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      flush()
    }

    const restore = () =>
      Object.defineProperty(window, 'openpi', {
        configurable: true,
        writable: true,
        value: originalOpenPi,
      })
    restorers.push(restore)
    return { tabs, dispose, click, navigateCalls, openExternal, restore }
  }

  it('routes clicks through the real event flow and re-fires on repeat clicks', () => {
    const world = setup()
    {
      // First click: opens the browser tab, mounts BrowserTab, navigates.
      world.click()
      expect(isBrowserTab(world.tabs.openFiles()[world.tabs.activeFileIdx()])).toBe(true)
      expect(world.navigateCalls).toEqual(['http://localhost:3000/demo'])
      expect(world.openExternal).not.toHaveBeenCalled()
      expect(world.tabs.pendingBrowserUrl()).toBeNull()

      // Second click on the same URL: the nonce re-fires navigation.
      world.click()
      expect(world.navigateCalls).toEqual([
        'http://localhost:3000/demo',
        'http://localhost:3000/demo',
      ])
      expect(world.tabs.pendingBrowserUrl()).toBeNull()
      expect(world.openExternal).not.toHaveBeenCalled()
    }
  })

  it('falls back to openExternal once the preview-tabs root is disposed', () => {
    const world = setup()
    world.click()
    expect(world.navigateCalls).toHaveLength(1)

    world.dispose()
    world.click()
    expect(world.openExternal).toHaveBeenCalledWith('http://localhost:3000/demo')
    expect(world.navigateCalls).toHaveLength(1)
  })
})
