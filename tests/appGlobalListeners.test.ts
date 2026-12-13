import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, flush } from 'solid-js'
import {
  registerAppGlobalListeners,
  type AppGlobalListenerDeps,
} from '../src/app/appGlobalListeners'

function installBridge() {
  Object.assign(window, {
    openpi: {
      getPref: vi.fn(async () => null),
      onFileFindShortcut: vi.fn(() => () => undefined),
      browser: { onBrowserShortcut: vi.fn(() => () => undefined) },
    },
  })
}

function makeDeps() {
  const fns = {
    setHomescreenOpen: vi.fn(),
    expandSidebar: vi.fn(),
    setCustomizationsOpen: vi.fn(),
    setCustomizationsInitialTab: vi.fn(),
    setCommandPaletteOpen: vi.fn(),
    setHiddenModels: vi.fn(),
    setFileFindOpen: vi.fn(),
  }
  const deps = {
    // SAFETY: the focus-sidebar-search listener never reaches the session or
    // file-manager surfaces — anything it did touch would throw TypeError,
    // pinning the seam.
    session: {},
    fileManager: {
      openFiles: () => [],
      activeFileIdx: () => 0,
      closeTabById: () => undefined,
    },
    archive: { loadPersistedPrefs: vi.fn() },
    appPrefs: { setupOnMount: () => () => undefined },
    keybindings: { setupKeydownHandler: () => () => undefined },
    ...fns,
    // SAFETY: same — partial deps, only the listener wiring is under test.
  } as unknown as AppGlobalListenerDeps
  return { deps, fns }
}

function register(deps: AppGlobalListenerDeps) {
  return createRoot((dispose) => {
    registerAppGlobalListeners(deps)
    return dispose
  })
}

describe('registerAppGlobalListeners — focus-sidebar-search', () => {
  beforeEach(() => installBridge())
  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('closes the homescreen, expands the sidebar and focuses the search input', async () => {
    const input = document.createElement('input')
    input.className = 'sidebar-search-input'
    document.body.appendChild(input)

    const { deps, fns } = makeDeps()
    const dispose = register(deps)
    flush()

    document.dispatchEvent(new CustomEvent('openpi:focus-sidebar-search'))
    expect(fns.setHomescreenOpen).toHaveBeenCalledWith(false)
    expect(fns.expandSidebar).toHaveBeenCalledTimes(1)

    // The focus lands on the next animation frame — the sidebar may have
    // remounted in between (Homescreen close unhides it).
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(document.activeElement).toBe(input)
    dispose()
  })

  it('stops listening after the root is disposed', async () => {
    const { deps, fns } = makeDeps()
    const dispose = register(deps)
    flush()
    dispose()

    document.dispatchEvent(new CustomEvent('openpi:focus-sidebar-search'))
    expect(fns.setHomescreenOpen).not.toHaveBeenCalled()
    expect(fns.expandSidebar).not.toHaveBeenCalled()
  })
})
