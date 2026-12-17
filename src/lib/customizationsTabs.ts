export const CUSTOMIZATIONS_TABS = [
  'extensions',
  'skills',
  'prompts',
  'themes',
  'settings',
  'general',
  'keybindings',
] as const

export type ActiveTab = (typeof CUSTOMIZATIONS_TABS)[number]

export function isCustomizationsTab(value: string | undefined): value is ActiveTab {
  return typeof value === 'string' && (CUSTOMIZATIONS_TABS as readonly string[]).includes(value)
}
