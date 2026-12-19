export {
  APPEARANCE_PREFERENCE_ITEMS,
  type AppearancePreferenceMeta,
  type AppearanceSectionId,
} from './appearanceMetadata'

export type ColorSchemePreference = 'system' | 'light' | 'dark'
export type ConversationStepsPreference = 'default' | 'verbose'
export type ContrastPreference = 'default' | 'strong'
export type ConversationWidthPreference = 'narrow' | 'default' | 'wide' | 'fill'
export type FontSizePreference = 13 | 14 | 15 | 16 | 17 | 18

export interface AppearancePreferences {
  colorScheme: ColorSchemePreference
  uiFont: string
  codeFont: string
  terminalFont: string
  conversationSteps: ConversationStepsPreference
  contrast: ContrastPreference
  fontSize: FontSizePreference
  conversationWidth: ConversationWidthPreference
  showContextIndicator: boolean
  floatingChatInput: boolean
  reduceMotion: boolean
  screenReaderMode: boolean
  darkBg: string
  darkFg: string
  darkAccent: string
  lightBg: string
  lightFg: string
  lightAccent: string
}

export const APPEARANCE_PREFERENCES_CHANGED_EVENT = 'openpi:appearance-preferences-changed'

export const COLOR_SCHEME_OPTIONS: ReadonlyArray<{ value: ColorSchemePreference; label: string }> =
  [
    { value: 'system', label: 'System' },
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
  ]

export const CONVERSATION_STEPS_OPTIONS: ReadonlyArray<{
  value: ConversationStepsPreference
  label: string
}> = [
  { value: 'default', label: 'Default' },
  { value: 'verbose', label: 'Verbose' },
]

export const CONTRAST_OPTIONS: ReadonlyArray<{ value: ContrastPreference; label: string }> = [
  { value: 'default', label: 'Default' },
  { value: 'strong', label: 'Strong' },
]

export const FONT_SIZE_OPTIONS: readonly FontSizePreference[] = [13, 14, 15, 16, 17, 18]

export const CONVERSATION_WIDTH_OPTIONS: ReadonlyArray<{
  value: ConversationWidthPreference
  label: string
}> = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'default', label: 'Default' },
  { value: 'wide', label: 'Wide' },
  { value: 'fill', label: 'Fill' },
]

export const CONVERSATION_WIDTH_CSS: Readonly<Record<ConversationWidthPreference, string>> = {
  narrow: '680px',
  default: '840px',
  wide: '1040px',
  fill: '100%',
}

export const DEFAULT_SCHEME_HEX = {
  dark: { bg: '#151517', fg: '#f7f3ee', accent: '#3b82f6' },
  light: { bg: '#ece7df', fg: '#171513', accent: '#2563eb' },
} as const

export const UI_FONT_SUGGESTIONS: readonly string[] = [
  'Inter',
  'Geist',
  'IBM Plex Sans',
  'Plus Jakarta Sans',
  'Helvetica Neue',
]

export const CODE_FONT_SUGGESTIONS: readonly string[] = [
  'Berkeley Mono',
  'JetBrains Mono',
  'IBM Plex Mono',
  'Geist Mono',
  'Fira Code',
]

export const TERMINAL_FONT_SUGGESTIONS: readonly string[] = [
  'JetBrainsMono Nerd Font Mono',
  'MesloLGS NF',
  'Hack Nerd Font Mono',
  'FiraCode Nerd Font Mono',
  'Berkeley Mono',
]

export const DEFAULT_APPEARANCE_PREFERENCES: AppearancePreferences = {
  colorScheme: 'system',
  uiFont: '',
  codeFont: '',
  terminalFont: '',
  conversationSteps: 'default',
  contrast: 'default',
  fontSize: 15,
  conversationWidth: 'fill',
  showContextIndicator: true,
  floatingChatInput: true,
  reduceMotion: false,
  screenReaderMode: false,
  darkBg: '',
  darkFg: '',
  darkAccent: '',
  lightBg: '',
  lightFg: '',
  lightAccent: '',
}

export const APPEARANCE_PREF_KEYS: Readonly<Record<keyof AppearancePreferences, string>> = {
  colorScheme: 'appearance.color_scheme',
  uiFont: 'appearance.ui_font',
  codeFont: 'appearance.code_font',
  terminalFont: 'appearance.terminal_font',
  conversationSteps: 'appearance.conversation_steps',
  contrast: 'appearance.contrast',
  fontSize: 'appearance.font_size',
  conversationWidth: 'appearance.conversation_width',
  showContextIndicator: 'appearance.show_context_indicator',
  floatingChatInput: 'appearance.floating_chat_input',
  reduceMotion: 'appearance.reduce_motion',
  screenReaderMode: 'appearance.screen_reader_mode',
  darkBg: 'appearance.dark_bg',
  darkFg: 'appearance.dark_fg',
  darkAccent: 'appearance.dark_accent',
  lightBg: 'appearance.light_bg',
  lightFg: 'appearance.light_fg',
  lightAccent: 'appearance.light_accent',
}
