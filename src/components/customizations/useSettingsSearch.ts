import { createMemo, createSignal, createTrackedEffect } from 'solid-js'
import { useColorScheme } from '../../lib/colorScheme'
import type { ActiveTab } from '../../lib/customizationsTabs'
import { searchSettings, type SettingSearchItem } from './settingsSearchIndex'

interface UseSettingsSearchOptions {
  activeType: () => ActiveTab
  onBeforeJump: () => void
  onSelectTab: (tab: ActiveTab) => void
  getContentEl: () => HTMLElement | undefined
  onSetPendingTarget: (id: string) => void
}

export function useSettingsSearch(options: UseSettingsSearchOptions) {
  const colorScheme = useColorScheme()
  const [searchQuery, setSearchQuery] = createSignal('')
  const [searchActiveIndex, setSearchActiveIndex] = createSignal(0)

  const searchGroups = createMemo(() => searchSettings(searchQuery(), colorScheme()))
  const flatSearchResults = createMemo(() => searchGroups().flatMap((group) => group.items))

  createTrackedEffect(() => {
    void searchQuery()
    void flatSearchResults().length
    setSearchActiveIndex(0)
  })

  const scrollActiveSearchRow = () => {
    queueMicrotask(() => {
      const row = options.getContentEl()?.querySelector<HTMLElement>('.osp-search-row.is-active')
      row?.scrollIntoView?.({ block: 'nearest' })
    })
  }

  const jumpToSearchResult = (item: SettingSearchItem) => {
    setSearchQuery('')
    options.onBeforeJump()
    options.onSelectTab(item.tab)
    options.onSetPendingTarget(item.sectionId)
  }

  const handleSearchKeyDown = (event: KeyboardEvent) => {
    if (!searchQuery().trim()) return
    const items = flatSearchResults()
    if (items.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSearchActiveIndex((idx) => (idx + 1) % items.length)
      scrollActiveSearchRow()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSearchActiveIndex((idx) => (idx - 1 + items.length) % items.length)
      scrollActiveSearchRow()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const selected = items[searchActiveIndex()] ?? items[0]
      if (selected) jumpToSearchResult(selected)
    }
  }

  return {
    searchQuery,
    setSearchQuery,
    searchGroups,
    searchActiveIndex,
    setSearchActiveIndex,
    jumpToSearchResult,
    handleSearchKeyDown,
  }
}
