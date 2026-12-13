import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, flush } from 'solid-js'
import {
  SIDEBAR_COLLAPSED_PREF,
  SIDEBAR_WIDTH_PREF,
  useSidebarChrome,
} from '../src/app/useSidebarChrome'

const prefs = new Map<string, string>()
const getPref = vi.fn(async (key: string) => prefs.get(key) ?? null)
const setPref = vi.fn(async (key: string, value: string) => {
  prefs.set(key, value)
})

async function flushPrefs() {
  // onSettled kicks the pref loads; flush schedules it, then let the
  // getPref chains resolve.
  flush()
  await Promise.resolve()
  await Promise.resolve()
}

function setWindowWidth(value: number) {
  Object.defineProperty(window, 'innerWidth', { value, configurable: true })
}

describe('useSidebarChrome', () => {
  beforeEach(() => {
    prefs.clear()
    getPref.mockClear()
    setPref.mockClear()
    // SAFETY: the tests only exercise the pref surface of the bridge; the
    // rest of the API is never reached, so a partial bridge is sufficient.
    Object.assign(window, { openpi: { getPref, setPref } })
    setWindowWidth(1600)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('clamps persisted and resized widths to 200–400, persisted on drag end', async () => {
    prefs.set(SIDEBAR_WIDTH_PREF, '900')
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => false }))
    await flushPrefs()
    expect(chrome.width()).toBe(400)

    chrome.resize(-1000)
    flush()
    expect(chrome.width()).toBe(200)
    // Live resize does not write the pref; drag end does.
    expect(setPref).not.toHaveBeenCalledWith(SIDEBAR_WIDTH_PREF, expect.anything())
    chrome.resize(120)
    flush()
    chrome.persistWidth()
    expect(chrome.width()).toBe(320)
    expect(setPref).toHaveBeenCalledWith(SIDEBAR_WIDTH_PREF, '320')
  })

  it('restores and persists the collapsed flag', async () => {
    prefs.set(SIDEBAR_COLLAPSED_PREF, 'true')
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => false }))
    await flushPrefs()
    expect(chrome.collapsed()).toBe(true)
    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(false)
    expect(prefs.get(SIDEBAR_COLLAPSED_PREF)).toBe('false')
  })

  it('auto-collapses below 1200px or with an expanded side panel — never persisted', async () => {
    let expanded = false
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => expanded }))
    await flushPrefs()
    expect(chrome.collapsed()).toBe(false)

    expanded = true
    expect(chrome.collapsed()).toBe(true)
    expanded = false
    setWindowWidth(1100)
    window.dispatchEvent(new Event('resize'))
    flush()
    expect(chrome.collapsed()).toBe(true)
    expect(prefs.has(SIDEBAR_COLLAPSED_PREF)).toBe(false)

    setWindowWidth(1600)
    window.dispatchEvent(new Event('resize'))
    flush()
    expect(chrome.collapsed()).toBe(false)
  })

  it('toggling while auto-collapsed expands via a session-only override', async () => {
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => true }))
    await flushPrefs()
    expect(chrome.collapsed()).toBe(true)

    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(false)
    expect(setPref).not.toHaveBeenCalledWith(SIDEBAR_COLLAPSED_PREF, expect.anything())

    // Toggling back re-collapses under the auto rule.
    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(true)

    // Expand again, then the auto condition ends — persisted state takes over.
    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(false)
  })

  it('the override resets when the auto condition ends and the persisted state applies', async () => {
    prefs.set(SIDEBAR_COLLAPSED_PREF, 'true')
    let expanded = true
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => expanded }))
    await flushPrefs()
    // Auto-collapsed despite the persisted collapse; toggling expands over it.
    expect(chrome.collapsed()).toBe(true)
    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(false)

    expanded = false
    flush()
    // Auto lifted: the override resets and the persisted collapse applies.
    expect(chrome.collapsed()).toBe(true)
    expect(prefs.get(SIDEBAR_COLLAPSED_PREF)).toBe('true')
  })

  it('toggle is a no-op while blocked (e.g. Homescreen open)', async () => {
    let blocked = false
    const chrome = createRoot(() =>
      useSidebarChrome({ sidePanelExpanded: () => false, toggleBlocked: () => blocked })
    )
    await flushPrefs()
    blocked = true
    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(false)
    expect(setPref).not.toHaveBeenCalledWith(SIDEBAR_COLLAPSED_PREF, expect.anything())
    blocked = false
    chrome.toggleCollapsed()
    flush()
    expect(chrome.collapsed()).toBe(true)
    expect(prefs.get(SIDEBAR_COLLAPSED_PREF)).toBe('true')
  })

  it('expand clears a user collapse persistently', async () => {
    prefs.set(SIDEBAR_COLLAPSED_PREF, 'true')
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => false }))
    await flushPrefs()
    expect(chrome.collapsed()).toBe(true)
    chrome.expand()
    flush()
    expect(chrome.collapsed()).toBe(false)
    expect(prefs.get(SIDEBAR_COLLAPSED_PREF)).toBe('false')
  })

  it('expand over an auto-collapse uses the session-only override', async () => {
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => true }))
    await flushPrefs()
    expect(chrome.collapsed()).toBe(true)
    chrome.expand()
    flush()
    expect(chrome.collapsed()).toBe(false)
    expect(setPref).not.toHaveBeenCalledWith(SIDEBAR_COLLAPSED_PREF, expect.anything())
  })
})
