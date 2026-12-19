import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyAppearancePreferences,
  buildCodeFontStack,
  buildTerminalFontStack,
  buildUiFontStack,
  clearAppliedPaletteTracking,
  DEFAULT_APPEARANCE_PREFERENCES,
  sanitizeFontPreference,
  sanitizeHexColor,
  saveAppearancePreferences,
} from '../src/lib/appearancePreferences'
import { applyThemeTokens, resetTheme } from '../src/lib/themeApply'
import { catppuccin, resetThemeDocument, stubBrowserComputedStyle } from './helpers/themeFixture'

describe('appearance preferences', () => {
  beforeEach(() => {
    clearAppliedPaletteTracking()
    resetThemeDocument()
    stubBrowserComputedStyle()
  })

  afterEach(() => {
    clearAppliedPaletteTracking()
    resetTheme()
    vi.unstubAllGlobals()
  })

  it('sanitizes font preferences before using them as CSS font-family values', () => {
    expect(sanitizeFontPreference('  JetBrains Mono, "Berkeley Mono", bad;font  ')).toBe(
      'JetBrains Mono, Berkeley Mono'
    )
  })

  it('rejects private macOS system font names and system font aliases', () => {
    expect(
      sanitizeFontPreference(
        '.SFNS-Regular, SF Pro Text, San Francisco, system-ui, -apple-system, BlinkMacSystemFont, Inter'
      )
    ).toBe('Inter')
  })

  it('builds the UI stack without macOS private system aliases', () => {
    const stack = buildUiFontStack('IBM Plex Sans')
    expect(stack).toMatch(/^"IBM Plex Sans", "abcNormal"/)
    expect(stack).not.toContain('system-ui')
    expect(stack).not.toContain('-apple-system')
    expect(stack).not.toContain('BlinkMacSystemFont')
  })

  it('prepends custom code font to the code stack and keeps mono fallbacks', () => {
    const stack = buildCodeFontStack('Berkeley Mono')
    expect(stack.startsWith('"Berkeley Mono"')).toBe(true)
    expect(stack).toContain('ui-monospace')
  })

  it('keeps bundled Nerd Font symbols in the terminal stack', () => {
    const stack = buildTerminalFontStack('JetBrainsMono Nerd Font Mono')
    expect(stack.startsWith('"JetBrainsMono Nerd Font Mono"')).toBe(true)
    expect(stack).toContain('"NerdFontsSymbols Nerd Font"')
  })

  it('exposes safe non-breaking defaults for expanded appearance settings', () => {
    expect(DEFAULT_APPEARANCE_PREFERENCES.conversationSteps).toBe('default')
    expect(DEFAULT_APPEARANCE_PREFERENCES.contrast).toBe('default')
    expect(DEFAULT_APPEARANCE_PREFERENCES.fontSize).toBe(15)
    expect(DEFAULT_APPEARANCE_PREFERENCES.conversationWidth).toBe('fill')
    expect(DEFAULT_APPEARANCE_PREFERENCES.showContextIndicator).toBe(true)
    expect(DEFAULT_APPEARANCE_PREFERENCES.floatingChatInput).toBe(true)
    expect(DEFAULT_APPEARANCE_PREFERENCES.reduceMotion).toBe(false)
    expect(DEFAULT_APPEARANCE_PREFERENCES.screenReaderMode).toBe(false)
  })

  it('validates hex colors strictly and rejects CSS injection payloads', () => {
    expect(sanitizeHexColor('#3B82F6')).toBe('#3b82f6')
    expect(sanitizeHexColor(' 070708 ')).toBe('#070708')
    expect(sanitizeHexColor('#fff')).toBe('')
    expect(sanitizeHexColor('#000000; background: red')).toBe('')
    expect(sanitizeHexColor('url(javascript:alert(1))')).toBe('')
  })

  it('applies contrast, reduced motion, font sizes, width, and per-scheme polarity', () => {
    applyAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorScheme: 'dark',
      contrast: 'strong',
      fontSize: 17,
      conversationWidth: 'narrow',
      reduceMotion: true,
      darkBg: '#070708',
      darkAccent: '#2f71e3',
    })

    const root = document.documentElement
    expect(root.dataset.colorScheme).toBe('dark')
    expect(root.dataset.contrast).toBe('strong')
    expect(root.dataset.reducedMotion).toBe('true')
    expect(root.style.getPropertyValue('--conversation-font-size')).toBe('17px')
    expect(root.style.getPropertyValue('--code-font-size')).toBe('15px')
    expect(root.style.getPropertyValue('--conversation-max-width')).toBe('680px')
    expect(root.style.getPropertyValue('--canvas')).toBe('#070708')
    expect(root.style.getPropertyValue('--surface-soft')).toContain('color-mix(in oklab')
    expect(root.style.getPropertyValue('--surface-soft')).toContain('white')
    expect(root.style.getPropertyValue('--accent')).toBe('#2f71e3')

    // Switching to light mode applies light-mode polarity and clears dark-only overrides.
    applyAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorScheme: 'light',
      contrast: 'default',
      reduceMotion: false,
      lightBg: '#f4f0e8',
    })
    expect(root.dataset.colorScheme).toBe('light')
    expect(root.dataset.contrast).toBeUndefined()
    expect(root.dataset.reducedMotion).toBeUndefined()
    expect(root.style.getPropertyValue('--canvas')).toBe('#f4f0e8')
    expect(root.style.getPropertyValue('--surface-card')).toContain('black')
    expect(root.style.getPropertyValue('--accent')).toBe('')
  })

  it('layers Strong contrast inline above Pi themes and restores theme vars on default', () => {
    applyThemeTokens(catppuccin)
    const beforeHairline = document.documentElement.style.getPropertyValue('--hairline')

    applyAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorScheme: 'dark',
      contrast: 'strong',
    })
    expect(document.documentElement.style.getPropertyValue('--hairline')).toBe('#3b3b44')
    expect(document.documentElement.style.getPropertyValue('--hairline')).not.toBe(beforeHairline)

    applyAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorScheme: 'dark',
      contrast: 'default',
    })
    expect(document.documentElement.style.getPropertyValue('--hairline')).toBe(beforeHairline)
  })

  it('layers manual palette overrides over Pi themes and restores theme vars when cleared', () => {
    applyThemeTokens(catppuccin)
    expect(document.documentElement.style.getPropertyValue('--canvas')).toBe('#181825')

    applyAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorScheme: 'dark',
      darkBg: '#101014',
    })
    expect(document.documentElement.style.getPropertyValue('--canvas')).toBe('#101014')

    applyAppearancePreferences({
      ...DEFAULT_APPEARANCE_PREFERENCES,
      colorScheme: 'dark',
      darkBg: '',
    })
    expect(document.documentElement.style.getPropertyValue('--canvas')).toBe('#181825')
  })

  it('normalizes and persists preference patches via saveAppearancePreferences', async () => {
    const setPref = vi.fn(async () => undefined)
    vi.stubGlobal('openpi', { setPref })

    const saved = await saveAppearancePreferences({
      uiFont: '  Inter, bad;font  ',
      darkAccent: '#3B82F6',
      lightBg: 'javascript:alert(1)',
      contrast: 'strong',
      fontSize: 16,
      conversationWidth: 'wide',
      reduceMotion: true,
    })

    expect(saved.uiFont).toBe('Inter')
    expect(saved.darkAccent).toBe('#3b82f6')
    expect(saved.lightBg).toBe('')
    expect(saved.contrast).toBe('strong')
    expect(saved.fontSize).toBe(16)
    expect(saved.conversationWidth).toBe('wide')
    expect(saved.reduceMotion).toBe(true)
    expect(setPref).toHaveBeenCalledWith('appearance.ui_font', 'Inter')
    expect(setPref).toHaveBeenCalledWith('appearance.dark_accent', '#3b82f6')
    expect(setPref).toHaveBeenCalledWith('appearance.light_bg', '')
    expect(setPref).toHaveBeenCalledWith('appearance.contrast', 'strong')
    expect(setPref).toHaveBeenCalledWith('appearance.font_size', '16')
    expect(setPref).toHaveBeenCalledWith('appearance.conversation_width', 'wide')
    expect(setPref).toHaveBeenCalledWith('appearance.reduce_motion', 'true')
  })
})
