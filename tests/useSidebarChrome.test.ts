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
    // SAFETY: the tests only exercise the pref surface of the bridge; the
    // rest of the API is never reached, so a partial bridge is sufficient.
    Object.assign(window, { openpi: { getPref, setPref } })
    setWindowWidth(1600)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('clamps persisted and resized widths to 200–400 and round-trips via prefs', async () => {
    prefs.set(SIDEBAR_WIDTH_PREF, '900')
    const chrome = createRoot(() => useSidebarChrome({ sidePanelExpanded: () => false }))
    await flushPrefs()
    expect(chrome.width()).toBe(400)

    chrome.resize(-1000)
    flush()
    expect(chrome.width()).toBe(200)
    expect(prefs.get(SIDEBAR_WIDTH_PREF)).toBe('200')
    chrome.resize(120)
    flush()
    expect(chrome.width()).toBe(320)
    expect(prefs.get(SIDEBAR_WIDTH_PREF)).toBe('320')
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
})
