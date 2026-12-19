import type { AppearancePreferences } from './appearanceTypes'

export type AppearanceSectionId =
  | 'chat'
  | 'appearance'
  | 'palette'
  | 'chat-layout'
  | 'side-panel'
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
    key: 'floatingChatInput',
    sectionId: 'side-panel',
    sectionLabel: 'Side Panel',
    label: 'Floating chat input',
    description: 'Show a floating input bar at the bottom when the side panel is maximized.',
    keywords: 'side panel floating chat input composer maximized advanced',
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
