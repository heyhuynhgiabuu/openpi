import { describe, expect, it } from 'vitest'
import { diffOptions } from '../src/components/review/reviewDiffRenderers'
import { terminalThemeFor } from '../src/components/terminal/terminalTheme'
import { formatKeyLabel, KEYBINDING_CONFIG, normalizeBinding } from '../src/lib/keybindings'
import { formatSessionTabTitle } from '../src/lib/sessionTitle'

describe('Wave 2 design system & UX fixes', () => {
  it('formats Mod cleanly and avoids literal Mod+ in default keybindings', () => {
    expect(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys).toBe('Alt+Shift+Cmd+N')
    expect(formatKeyLabel('Mod+Alt+Shift+N')).toBe('⌘+⌥+⇧+N')
    expect(normalizeBinding('Mod+Alt+Shift+N')).toBe('Alt+Shift+Cmd+N')
  })

  it('replaces raw ISO timestamp filenames with New session in tab titles', () => {
    expect(formatSessionTabTitle('2026-12-07T17-14-43_abc123')).toBe('New session')
    expect(formatSessionTabTitle('2026-12-07T17-14')).toBe('New session')
    expect(formatSessionTabTitle('session')).toBe('New session')
    expect(formatSessionTabTitle('')).toBe('New session')
    expect(formatSessionTabTitle('Fix light mode diff')).toBe('Fix light mode diff')
  })

  it('selects matching light/dark diff and terminal themes', () => {
    const lightDiff = diffOptions('split', {}, 'light')
    const darkDiff = diffOptions('split', {}, 'dark')
    expect(lightDiff.theme).toBe('pierre-light')
    expect(lightDiff.themeType).toBe('light')
    expect(darkDiff.theme).toBe('pierre-dark')
    expect(darkDiff.themeType).toBe('dark')

    const lightTerm = terminalThemeFor('light')
    const darkTerm = terminalThemeFor('dark')
    expect(lightTerm.background).not.toBe(darkTerm.background)
    expect(lightTerm.foreground).not.toBe(darkTerm.foreground)
  })
})
