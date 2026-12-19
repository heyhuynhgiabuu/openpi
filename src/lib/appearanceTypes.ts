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
  reduceMotion: 'appearance.reduce_motion',
  screenReaderMode: 'appearance.screen_reader_mode',
  darkBg: 'appearance.dark_bg',
  darkFg: 'appearance.dark_fg',
  darkAccent: 'appearance.dark_accent',
  lightBg: 'appearance.light_bg',
  lightFg: 'appearance.light_fg',
  lightAccent: 'appearance.light_accent',
}

export type AppearanceSectionId =
  | 'chat'
  | 'appearance'
  | 'palette'
  | 'chat-layout'
  | 'accessibility'

export interface AppearancePreferenceMeta {
  key: keyof AppearancePreferences
  sectionId: AppearanceSectionId
  sectionLabel: string
  label: string
  description: string
  keywords: string
}

export const APPEARANCE_PREFERENCE_ITEMS: readonly AppearancePreferenceMeta[] = [
  {
    key: 'conversationSteps',
    sectionId: 'chat',
    sectionLabel: 'Chat',
    label: 'Conversation steps',
    description:
      'Choose whether completed tool worklogs stay collapsed (Default) or expanded (Verbose).',
    keywords: 'chat worklog steps verbose default expanded collapsed',
  },
  {
    key: 'colorScheme',
    sectionId: 'appearance',
    sectionLabel: 'Appearance',
    label: 'Theme',
    description: 'Choose whether OpenPi follows the system, light, or dark interface scheme.',
    keywords: 'theme color scheme system dark light mode',
  },
  {
    key: 'contrast',
    sectionId: 'appearance',
    sectionLabel: 'Appearance',
    label: 'Contrast',
    description: 'Strengthen border hairlines, focus rings, and secondary text contrast.',
    keywords: 'contrast strong default borders accessibility',
  },
  {
    key: 'uiFont',
    sectionId: 'appearance',
    sectionLabel: 'Appearance',
    label: 'UI font',
    description: 'Font family used throughout the interface.',
    keywords: 'font family ui sans typography',
  },
  {
    key: 'codeFont',
    sectionId: 'appearance',
    sectionLabel: 'Appearance',
    label: 'Code font',
    description: 'Font family used in code blocks, diffs, and inline code.',
    keywords: 'font family code mono typography',
  },
  {
    key: 'terminalFont',
    sectionId: 'appearance',
    sectionLabel: 'Appearance',
    label: 'Terminal font',
    description: 'Font family used by xterm shells; Nerd Font symbols stay in the fallback stack.',
    keywords: 'font family terminal xterm nerd font mono',
  },
  {
    key: 'fontSize',
    sectionId: 'appearance',
    sectionLabel: 'Appearance',
    label: 'Font size',
    description: 'Base font size for conversation messages, code blocks, composer, and terminal.',
    keywords: 'font size text scale px conversation code terminal',
  },
  {
    key: 'darkBg',
    sectionId: 'palette',
    sectionLabel: 'Theme Colors',
    label: 'Background color',
    description: 'Override the base canvas color and derive tonal surfaces for Dark Theme.',
    keywords: 'dark theme background bg canvas hex color palette',
  },
  {
    key: 'darkFg',
    sectionId: 'palette',
    sectionLabel: 'Theme Colors',
    label: 'Foreground color',
    description: 'Override primary ink color and derive secondary text tones for Dark Theme.',
    keywords: 'dark theme foreground fg text ink hex color palette',
  },
  {
    key: 'darkAccent',
    sectionId: 'palette',
    sectionLabel: 'Theme Colors',
    label: 'Accent color',
    description: 'Override the accent highlight color for Dark Theme.',
    keywords: 'dark theme accent highlight hex color palette',
  },
  {
    key: 'lightBg',
    sectionId: 'palette',
    sectionLabel: 'Theme Colors',
    label: 'Light background color',
    description: 'Override the base canvas color and derive tonal surfaces for Light Theme.',
    keywords: 'light theme background bg canvas hex color palette',
  },
  {
    key: 'lightFg',
    sectionId: 'palette',
    sectionLabel: 'Theme Colors',
    label: 'Light foreground color',
    description: 'Override primary ink color and derive secondary text tones for Light Theme.',
    keywords: 'light theme foreground fg text ink hex color palette',
  },
  {
    key: 'lightAccent',
    sectionId: 'palette',
    sectionLabel: 'Theme Colors',
    label: 'Light accent color',
    description: 'Override the accent highlight color for Light Theme.',
    keywords: 'light theme accent highlight hex color palette',
  },
  {
    key: 'conversationWidth',
    sectionId: 'chat-layout',
    sectionLabel: 'Chat Layout',
    label: 'Conversation width',
    description: 'Configure the maximum width of the conversation panel and composer.',
    keywords: 'chat layout conversation width narrow default wide fill advanced',
  },
  {
    key: 'showContextIndicator',
    sectionId: 'chat-layout',
    sectionLabel: 'Chat Layout',
    label: 'Context and quota indicator',
    description: 'Show how full the context window is next to the model picker in the composer.',
    keywords: 'chat layout context window quota indicator token usage badge advanced',
  },
  {
    key: 'reduceMotion',
    sectionId: 'accessibility',
    sectionLabel: 'Accessibility',
    label: 'Reduce motion',
    description: 'Disable animations and smooth transitions across OpenPi.',
    keywords: 'accessibility reduce motion animation transitions advanced',
  },
  {
    key: 'screenReaderMode',
    sectionId: 'accessibility',
    sectionLabel: 'Accessibility',
    label: 'Screen reader mode',
    description: 'Enable xterm.js screen reader mode for accessible terminal output.',
    keywords: 'accessibility screen reader xterm terminal advanced',
  },
]
