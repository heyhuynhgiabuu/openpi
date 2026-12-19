export const CUSTOMIZATIONS_TABS = [
  'general',
  'appearance',
  'notifications',
  'keybindings',
  'models',
  'permissions',
  'runtime',
  'extensions',
  'skills',
  'prompts',
  'remote',
] as const

export type ActiveTab = (typeof CUSTOMIZATIONS_TABS)[number]

const LEGACY_TAB_ALIASES: Readonly<Record<string, ActiveTab>> = {
  settings: 'models',
  themes: 'appearance',
}

export function isCustomizationsTab(value: string | undefined): value is ActiveTab {
  return typeof value === 'string' && (CUSTOMIZATIONS_TABS as readonly string[]).includes(value)
}

/** Resolve canonical tab IDs and legacy aliases (`settings` -> `models`, `themes` -> `appearance`). */
export function resolveCustomizationsTab(value: string | undefined): ActiveTab | undefined {
  if (typeof value !== 'string') return undefined
  if (isCustomizationsTab(value)) return value
  return LEGACY_TAB_ALIASES[value]
}

export const WIDE_TABS: ReadonlySet<ActiveTab> = new Set([
  'extensions',
  'skills',
  'prompts',
  'keybindings',
])

export const INVENTORY_TABS: ReadonlySet<ActiveTab> = new Set(['extensions', 'skills', 'prompts'])
