import { APPEARANCE_PREFERENCE_ITEMS } from '../../lib/appearancePreferences'
import type { ActiveTab } from '../../lib/customizationsTabs'
import { getActiveColorScheme } from '../../lib/colorScheme'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import { DISPLAY_PREFERENCES } from '../../lib/displayPreferences'
import { NOTIFICATION_PREFERENCES } from '../../lib/notificationPreferences'
import { POLICY_PREFERENCES } from '../../lib/policyPreferences'
import { SOUND_PREFERENCES } from '../../lib/soundPreferences'
import { UPDATE_PREFERENCES } from '../../lib/updatePreferences'
import { STATIC_SEEDS, TAB_LABELS } from './settingsSearchSeeds'
import { SECTIONS } from './settingsSections'

export interface SettingSearchItem {
  id: string
  tab: ActiveTab
  tabLabel: string
  sectionId: string
  sectionLabel: string
  title: string
  description: string
  keywords: string
}

export interface SettingSearchGroup {
  tab: ActiveTab
  tabLabel: string
  items: SettingSearchItem[]
}

interface PrefMetaLike {
  key: string
  label: string
  description: string
}

function fromMetas(
  prefix: string,
  tab: ActiveTab,
  sectionId: string,
  sectionLabel: string,
  keywords: string,
  metas: readonly PrefMetaLike[]
): SettingSearchItem[] {
  return metas.map((item) => ({
    id: `${prefix}-${item.key}`,
    tab,
    tabLabel: TAB_LABELS[tab],
    sectionId,
    sectionLabel,
    title: item.label,
    description: item.description,
    keywords: `${keywords} ${item.key}`,
  }))
}

function buildStaticItems(): SettingSearchItem[] {
  const items: SettingSearchItem[] = STATIC_SEEDS.map(
    ([id, tab, sectionId, sectionLabel, title, description, keywords]) => ({
      id,
      tab,
      tabLabel: TAB_LABELS[tab],
      sectionId,
      sectionLabel,
      title,
      description,
      keywords,
    })
  )

  for (const item of APPEARANCE_PREFERENCE_ITEMS) {
    items.push({
      id: `appearance-${item.key}`,
      tab: 'appearance',
      tabLabel: TAB_LABELS.appearance,
      sectionId: item.sectionId,
      sectionLabel: item.sectionLabel,
      title: item.label,
      description: item.description,
      keywords: `${item.keywords} ${item.key}`,
    })
  }

  items.push(
    ...fromMetas(
      'timeline',
      'general',
      'timeline',
      'Timeline',
      'timeline display',
      DISPLAY_PREFERENCES
    ),
    ...fromMetas(
      'update',
      'general',
      'updates',
      'Updates',
      'update release notes',
      UPDATE_PREFERENCES
    ),
    ...fromMetas(
      'notif',
      'notifications',
      'system-notifications',
      'System notifications',
      'notifications alert badge',
      NOTIFICATION_PREFERENCES
    ),
    ...fromMetas(
      'sound',
      'notifications',
      'sounds',
      'Sound effects',
      'sound audio chime alert',
      SOUND_PREFERENCES
    ),
    ...fromMetas(
      'policy',
      'permissions',
      'permissions',
      'Permissions',
      'policy security permission',
      POLICY_PREFERENCES
    )
  )
  for (const section of SECTIONS) {
    for (const field of section.fields) {
      items.push({
        id: `runtime-${field.key}`,
        tab: 'runtime',
        tabLabel: TAB_LABELS.runtime,
        sectionId: section.id,
        sectionLabel: section.label,
        title: field.label,
        description: field.description,
        keywords: `${section.label} ${field.key} runtime pi settings`,
      })
    }
  }
  return items
}

export const SETTINGS_SEARCH_INDEX: readonly SettingSearchItem[] = buildStaticItems()

export function searchSettings(
  query: string,
  activeScheme: 'light' | 'dark' = getActiveColorScheme()
): SettingSearchGroup[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)
  if (tokens.length === 0) return []

  const hiddenPrefix = activeScheme === 'light' ? 'appearance-dark' : 'appearance-light'
  const caps = runtimeCapabilities()
  const scored: Array<{ item: SettingSearchItem; score: number }> = []
  for (const item of SETTINGS_SEARCH_INDEX) {
    if (item.id.startsWith(hiddenPrefix)) continue
    if (!(caps.canManageRemoteHost || caps.canManageDevices) && item.tab === 'remote') continue
    if (!caps.canManageRemoteHost && item.id === 'remote-network-proxy') continue
    if (!caps.canUpdateApp && item.sectionId === 'updates') continue
    if (caps.isWebMode && item.id.startsWith('policy-')) continue
    const title = item.title.toLowerCase()
    const section = item.sectionLabel.toLowerCase()
    const tab = item.tabLabel.toLowerCase()
    const desc = item.description.toLowerCase()
    const haystack = `${title} ${section} ${tab} ${desc} ${item.keywords.toLowerCase()}`
    if (!tokens.every((token) => haystack.includes(token))) continue

    let score = 0
    for (const token of tokens) {
      if (title.startsWith(token)) score += 30
      else if (title.includes(token)) score += 20
      else if (section.includes(token) || tab.includes(token)) score += 10
      else score += 5
    }
    scored.push({ item, score })
  }

  scored.sort((a, b) => b.score - a.score)
  const grouped = new Map<ActiveTab, SettingSearchGroup>()
  for (const { item } of scored) {
    const existing = grouped.get(item.tab)
    if (existing) existing.items.push(item)
    else grouped.set(item.tab, { tab: item.tab, tabLabel: item.tabLabel, items: [item] })
  }
  return [...grouped.values()]
}
