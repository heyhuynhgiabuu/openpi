import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildKeybindingEntries,
  DEFAULT_KEYBINDINGS,
  eventMatchesBinding,
  findBinding,
  KEYBINDING_ACTION_IDS,
  KEYBINDING_CONFIG,
  KEYBINDINGS_PREF_KEY,
  keyEventToBinding,
  loadCustomKeybindings,
  saveCustomKeybindings,
} from '../src/lib/keybindings'

const mockOpenPiPrefs = (initial: Record<string, string | null> = {}) => {
  const prefs = new Map<string, string | null>(Object.entries(initial))
  const getPref = vi.fn((key: string) => Promise.resolve(prefs.get(key) ?? null))
  const setPref = vi.fn((key: string, value: string) => {
    prefs.set(key, value)
    return Promise.resolve()
  })

  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: { getPref, setPref },
  })

  return { getPref, setPref, prefs }
}

describe('keybindings config', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('keeps action ids, config entries, and default entries in exact parity', () => {
    const actionIds = [...KEYBINDING_ACTION_IDS]
    const configIds = Object.keys(KEYBINDING_CONFIG)
    const defaultIds = DEFAULT_KEYBINDINGS.map((entry) => entry.id)

    expect(new Set(actionIds).size).toBe(actionIds.length)
    expect(configIds.sort()).toEqual([...actionIds].sort())
    expect(defaultIds).toEqual(actionIds)
    expect(DEFAULT_KEYBINDINGS).toHaveLength(actionIds.length)
  })

  it('builds one runtime entry for every configured action id', () => {
    const entries = buildKeybindingEntries({
      toggleSidebar: 'Ctrl+B',
      clearInput: 'Unassigned',
    })

    expect(entries.map((entry) => entry.id)).toEqual([...KEYBINDING_ACTION_IDS])
    expect(findBinding(entries, 'toggleSidebar')).toBe('Ctrl+B')
    expect(findBinding(entries, 'clearInput')).toBe('Unassigned')
    expect(entries.find((entry) => entry.id === 'toggleSidebar')?.isModified).toBe(true)
    expect(entries.find((entry) => entry.id === 'newSession')?.keys).toBe(
      KEYBINDING_CONFIG.newSession.defaultKeys
    )
  })

  it('matches keyboard events against configured bindings after normalization', () => {
    const event = new KeyboardEvent('keydown', {
      key: 'b',
      metaKey: true,
      shiftKey: true,
    })

    expect(eventMatchesBinding(event, 'Shift+Cmd+B')).toBe(true)
    expect(eventMatchesBinding(event, 'Cmd+Shift+B')).toBe(true)
    expect(eventMatchesBinding(event, 'Unassigned')).toBe(false)
  })

  describe('Cmd-based bindings across platforms', () => {
    const press = (mods: { ctrlKey?: boolean; metaKey?: boolean }) =>
      new KeyboardEvent('keydown', { key: 'r', shiftKey: true, ...mods })
    const rename = KEYBINDING_CONFIG.renameSession.defaultKeys

    it('off macOS, Ctrl fires a Cmd default (the Windows/Linux bug)', () => {
      expect(eventMatchesBinding(press({ ctrlKey: true }), rename, false)).toBe(true)
    })

    it('off macOS, the Windows/Super key still fires it, and a binding written with Ctrl too', () => {
      expect(eventMatchesBinding(press({ metaKey: true }), rename, false)).toBe(true)
      expect(eventMatchesBinding(press({ ctrlKey: true }), 'Shift+Ctrl+R', false)).toBe(true)
    })

    it('on macOS, Cmd and Ctrl stay distinct', () => {
      expect(eventMatchesBinding(press({ metaKey: true }), rename, true)).toBe(true)
      expect(eventMatchesBinding(press({ ctrlKey: true }), rename, true)).toBe(false)
      const ctrlC = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })
      expect(eventMatchesBinding(ctrlC, 'Ctrl+C', true)).toBe(true)
      expect(eventMatchesBinding(ctrlC, 'Cmd+C', true)).toBe(false)
    })

    it('off macOS, modifiers other than Cmd/Ctrl still have to match', () => {
      expect(eventMatchesBinding(press({ ctrlKey: true }), 'Cmd+R', false)).toBe(false)
      const altR = new KeyboardEvent('keydown', { key: 'r', altKey: true, shiftKey: true })
      expect(eventMatchesBinding(altR, rename, false)).toBe(false)
    })

    it('resolves macOS Option-composed and dead keys via event.code (e.g. Cmd+Option+O)', () => {
      const cmdOptO = new KeyboardEvent('keydown', {
        key: 'ø',
        code: 'KeyO',
        altKey: true,
        metaKey: true,
      })
      expect(keyEventToBinding(cmdOptO, true)).toBe('Alt+Cmd+O')
      expect(
        eventMatchesBinding(cmdOptO, KEYBINDING_CONFIG.toggleOverviewPanel.defaultKeys, true)
      ).toBe(true)

      const cmdOptShiftN = new KeyboardEvent('keydown', {
        key: 'Dead',
        code: 'KeyN',
        altKey: true,
        shiftKey: true,
        metaKey: true,
      })
      expect(
        eventMatchesBinding(cmdOptShiftN, KEYBINDING_CONFIG.newWorktreeSession.defaultKeys, true)
      ).toBe(true)

      const cmdOptBracket = new KeyboardEvent('keydown', {
        key: '“',
        code: 'BracketLeft',
        altKey: true,
        metaKey: true,
      })
      expect(
        eventMatchesBinding(cmdOptBracket, KEYBINDING_CONFIG.previousMessage.defaultKeys, true)
      ).toBe(true)

      const altUp = new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        code: 'ArrowUp',
        altKey: true,
      })
      expect(keyEventToBinding(altUp, true)).toBe('Alt+Up')

      // Non-QWERTY Alt shortcut with valid ASCII e.key preserves the layout key instead of QWERTY e.code.
      const azertyCtrlAltA = new KeyboardEvent('keydown', {
        key: 'a',
        code: 'KeyQ',
        altKey: true,
        ctrlKey: true,
      })
      expect(keyEventToBinding(azertyCtrlAltA, true)).toBe('Ctrl+Alt+A')

      // Windows AltGr text entry (e.g. Polish AltGr+O -> 'ó') must not match Overview shortcut.
      const windowsAltGrO = new KeyboardEvent('keydown', {
        key: 'ó',
        code: 'KeyO',
        ctrlKey: true,
        altKey: true,
      })
      expect(
        eventMatchesBinding(windowsAltGrO, KEYBINDING_CONFIG.toggleOverviewPanel.defaultKeys, false)
      ).toBe(false)
    })
  })

  it('loads only known persisted keybinding overrides', async () => {
    mockOpenPiPrefs({
      [KEYBINDINGS_PREF_KEY]: JSON.stringify({
        toggleSidebar: 'Ctrl+B',
        unknownAction: 'Cmd+U',
      }),
    })

    await expect(loadCustomKeybindings()).resolves.toEqual({
      toggleSidebar: 'Ctrl+B',
    })
  })

  it('sanitizes saved overrides and dispatches the sanitized change event', async () => {
    const { setPref } = mockOpenPiPrefs()
    const listener = vi.fn()
    window.addEventListener('openpi:keybindings-changed', listener)

    await saveCustomKeybindings({
      toggleSidebar: 'Ctrl+B',
      unknownAction: 'Cmd+U',
    } as Parameters<typeof saveCustomKeybindings>[0])

    expect(setPref).toHaveBeenCalledWith(
      KEYBINDINGS_PREF_KEY,
      JSON.stringify({ toggleSidebar: 'Ctrl+B' })
    )
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { toggleSidebar: 'Ctrl+B' } })
    )

    window.removeEventListener('openpi:keybindings-changed', listener)
  })
})
