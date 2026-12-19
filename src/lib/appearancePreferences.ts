import { applyAppearancePaletteOverrides, sanitizeHexColor } from './appearancePalette'
import {
  APPEARANCE_PREF_KEYS,
  APPEARANCE_PREFERENCES_CHANGED_EVENT,
  type AppearancePreferences,
  type ColorSchemePreference,
  type ContrastPreference,
  CONVERSATION_WIDTH_CSS,
  type ConversationStepsPreference,
  type ConversationWidthPreference,
  DEFAULT_APPEARANCE_PREFERENCES,
  FONT_SIZE_OPTIONS,
  type FontSizePreference,
} from './appearanceTypes'
import { setAppearanceState } from './useAppearanceState'

export * from './appearanceTypes'
export { clearAppliedPaletteTracking, sanitizeHexColor } from './appearancePalette'

const UI_FONT_FALLBACKS = [
  '"abcNormal"',
  '"abcNormal Fallback"',
  'Inter',
  '"Helvetica Neue"',
  'Arial',
  '"Segoe UI"',
  'sans-serif',
]

const CODE_FONT_FALLBACKS = [
  '"Berkeley Mono"',
  '"IBM Plex Mono"',
  '"JetBrains Mono"',
  '"Geist Mono"',
  'ui-monospace',
  'SFMono-Regular',
  'Menlo',
  'Monaco',
  'Consolas',
  '"Liberation Mono"',
  'monospace',
]

const TERMINAL_FONT_FALLBACKS = [
  '"MesloLGS NF"',
  '"MesloLGM Nerd Font Mono"',
  '"Meslo LG M for Powerline"',
  '"Hack Nerd Font Mono"',
  '"FiraCode Nerd Font Mono"',
  '"JetBrainsMono Nerd Font Mono"',
  '"SauceCodePro Nerd Font Mono"',
  '"Berkeley Mono"',
  '"JetBrains Mono"',
  '"IBM Plex Mono"',
  'SFMono-Regular',
  'Menlo',
  'Monaco',
  'Consolas',
  '"Liberation Mono"',
  'ui-monospace',
  '"Source Code Pro for Powerline"',
  '"NerdFontsSymbols Nerd Font"',
  '"Symbols Nerd Font Mono"',
  '"Symbols Nerd Font"',
  '"Symbol Neu for Powerline"',
  'monospace',
]

let latestPrefs: AppearancePreferences = { ...DEFAULT_APPEARANCE_PREFERENCES }
let saveSeq = 0

function normalizeColorScheme(value: string | null): ColorSchemePreference {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system'
}

function normalizeConversationSteps(value: string | null): ConversationStepsPreference {
  return value === 'verbose' ? 'verbose' : 'default'
}

function normalizeContrast(value: string | null): ContrastPreference {
  return value === 'strong' ? 'strong' : 'default'
}

function normalizeFontSize(value: string | number | null): FontSizePreference {
  const num = Number(value)
  return (FONT_SIZE_OPTIONS as readonly number[]).includes(num) ? (num as FontSizePreference) : 15
}

function normalizeConversationWidth(value: string | null): ConversationWidthPreference {
  return value === 'narrow' || value === 'default' || value === 'wide' || value === 'fill'
    ? value
    : 'fill'
}

function normalizeBoolean(value: string | boolean | null, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

export function sanitizeFontPreference(value: string | null): string {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
    .filter((part) => /^[\w\s.\-+]+$/.test(part))
    .filter((part) => !part.startsWith('.'))
    .filter((part) => !/^SF (Pro|Compact)\b/i.test(part))
    .filter((part) => !/^San Francisco\b/i.test(part))
    .filter((part) => !['system-ui', '-apple-system', 'BlinkMacSystemFont'].includes(part))
    .slice(0, 4)
    .join(', ')
    .slice(0, 160)
}

function quoteFontFamilyName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ''
  if (
    /^(ui-|system-ui|monospace|sans-serif|serif|cursive|fantasy|emoji|math|fangsong)/.test(trimmed)
  )
    return trimmed
  return `"${trimmed.replaceAll('"', '')}"`
}

export function buildFontStack(preferred: string, fallbacks: readonly string[]): string {
  const customFonts = sanitizeFontPreference(preferred)
    .split(',')
    .map(quoteFontFamilyName)
    .filter(Boolean)
  return [...customFonts, ...fallbacks]
    .filter((font, index, fonts) => fonts.indexOf(font) === index)
    .join(', ')
}

export const buildUiFontStack = (preferred: string): string =>
  buildFontStack(preferred, UI_FONT_FALLBACKS)
export const buildCodeFontStack = (preferred: string): string =>
  buildFontStack(preferred, CODE_FONT_FALLBACKS)
export const buildTerminalFontStack = (preferred: string): string =>
  buildFontStack(preferred, TERMINAL_FONT_FALLBACKS)

function normalizePrefValue<K extends keyof AppearancePreferences>(
  key: K,
  value: AppearancePreferences[K]
): AppearancePreferences[K] {
  const k: keyof AppearancePreferences = key
  switch (k) {
    case 'colorScheme':
      return normalizeColorScheme(String(value)) as AppearancePreferences[K]
    case 'uiFont':
    case 'codeFont':
    case 'terminalFont':
      return sanitizeFontPreference(String(value)) as AppearancePreferences[K]
    case 'conversationSteps':
      return normalizeConversationSteps(String(value)) as AppearancePreferences[K]
    case 'contrast':
      return normalizeContrast(String(value)) as AppearancePreferences[K]
    case 'fontSize':
      return normalizeFontSize(value as string | number) as AppearancePreferences[K]
    case 'conversationWidth':
      return normalizeConversationWidth(String(value)) as AppearancePreferences[K]
    case 'showContextIndicator':
    case 'floatingChatInput':
      return normalizeBoolean(value as boolean | string, true) as AppearancePreferences[K]
    case 'reduceMotion':
    case 'screenReaderMode':
      return normalizeBoolean(value as boolean | string, false) as AppearancePreferences[K]
    case 'darkBg':
    case 'darkFg':
    case 'darkAccent':
    case 'lightBg':
    case 'lightFg':
    case 'lightAccent':
      return sanitizeHexColor(String(value)) as AppearancePreferences[K]
    default: {
      const exhaustive: never = k
      return exhaustive
    }
  }
}

export async function loadAppearancePreferences(): Promise<AppearancePreferences> {
  const keys = Object.keys(APPEARANCE_PREF_KEYS) as Array<keyof AppearancePreferences>
  const raws = await Promise.all(
    keys.map((key) => window.openpi.getPref(APPEARANCE_PREF_KEYS[key]))
  )
  const rawMap = new Map<keyof AppearancePreferences, string | null>()
  keys.forEach((key, idx) => rawMap.set(key, raws[idx] ?? null))

  const next: AppearancePreferences = {
    colorScheme: normalizeColorScheme(rawMap.get('colorScheme') ?? null),
    uiFont: sanitizeFontPreference(rawMap.get('uiFont') ?? null),
    codeFont: sanitizeFontPreference(rawMap.get('codeFont') ?? null),
    terminalFont: sanitizeFontPreference(rawMap.get('terminalFont') ?? null),
    conversationSteps: normalizeConversationSteps(rawMap.get('conversationSteps') ?? null),
    contrast: normalizeContrast(rawMap.get('contrast') ?? null),
    fontSize: normalizeFontSize(rawMap.get('fontSize') ?? null),
    conversationWidth: normalizeConversationWidth(rawMap.get('conversationWidth') ?? null),
    showContextIndicator: normalizeBoolean(rawMap.get('showContextIndicator') ?? null, true),
    floatingChatInput: normalizeBoolean(rawMap.get('floatingChatInput') ?? null, true),
    reduceMotion: normalizeBoolean(rawMap.get('reduceMotion') ?? null, false),
    screenReaderMode: normalizeBoolean(rawMap.get('screenReaderMode') ?? null, false),
    darkBg: sanitizeHexColor(rawMap.get('darkBg') ?? null),
    darkFg: sanitizeHexColor(rawMap.get('darkFg') ?? null),
    darkAccent: sanitizeHexColor(rawMap.get('darkAccent') ?? null),
    lightBg: sanitizeHexColor(rawMap.get('lightBg') ?? null),
    lightFg: sanitizeHexColor(rawMap.get('lightFg') ?? null),
    lightAccent: sanitizeHexColor(rawMap.get('lightAccent') ?? null),
  }
  latestPrefs = next
  return next
}

function broadcastPreferences(next: AppearancePreferences): void {
  latestPrefs = next
  setAppearanceState(next)
  applyAppearancePreferences(next)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(APPEARANCE_PREFERENCES_CHANGED_EVENT, { detail: next }))
  }
}

export async function saveAppearancePreferences(
  patch: Partial<AppearancePreferences>
): Promise<AppearancePreferences> {
  const seq = ++saveSeq
  const normalizedPatch: Partial<AppearancePreferences> = {}
  const entries = Object.entries(patch) as Array<
    [keyof AppearancePreferences, AppearancePreferences[keyof AppearancePreferences]]
  >
  for (const [key, value] of entries) {
    if (value === undefined) continue
    ;(normalizedPatch as Record<string, unknown>)[key] = normalizePrefValue(key, value)
  }

  const next: AppearancePreferences = { ...latestPrefs, ...normalizedPatch }
  broadcastPreferences(next)

  await Promise.all(
    (
      Object.entries(normalizedPatch) as Array<
        [keyof AppearancePreferences, AppearancePreferences[keyof AppearancePreferences]]
      >
    ).map(([key, value]) => window.openpi.setPref(APPEARANCE_PREF_KEYS[key], String(value)))
  )
  return seq === saveSeq ? next : latestPrefs
}

export async function saveAppearancePreference<K extends keyof AppearancePreferences>(
  key: K,
  value: AppearancePreferences[K]
): Promise<AppearancePreferences> {
  return saveAppearancePreferences({ [key]: value } as Partial<AppearancePreferences>)
}

export function resolvedColorScheme(colorScheme: ColorSchemePreference): 'light' | 'dark' {
  if (colorScheme !== 'system') return colorScheme
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark'
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function applyAppearancePreferences(prefs: AppearancePreferences): void {
  latestPrefs = prefs
  setAppearanceState(prefs)
  if (typeof document === 'undefined') return

  const root = document.documentElement
  const scheme = resolvedColorScheme(prefs.colorScheme)
  root.dataset.colorScheme = scheme
  root.style.colorScheme = scheme
  if (prefs.contrast === 'strong') root.dataset.contrast = 'strong'
  else delete root.dataset.contrast
  if (prefs.reduceMotion) root.dataset.reducedMotion = 'true'
  else delete root.dataset.reducedMotion

  root.style.setProperty('--font-ui', buildUiFontStack(prefs.uiFont))
  root.style.setProperty('--font-code', buildCodeFontStack(prefs.codeFont))
  root.style.setProperty('--font-terminal', buildTerminalFontStack(prefs.terminalFont))
  root.style.setProperty('--conversation-font-size', `${prefs.fontSize}px`)
  root.style.setProperty('--code-font-size', `${Math.max(11, prefs.fontSize - 2)}px`)
  root.style.setProperty(
    '--conversation-max-width',
    CONVERSATION_WIDTH_CSS[prefs.conversationWidth]
  )

  applyAppearancePaletteOverrides(
    scheme,
    prefs.contrast,
    scheme === 'light'
      ? { bg: prefs.lightBg, fg: prefs.lightFg, accent: prefs.lightAccent }
      : { bg: prefs.darkBg, fg: prefs.darkFg, accent: prefs.darkAccent }
  )
}
