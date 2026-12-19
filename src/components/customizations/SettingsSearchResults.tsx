import { ChevronRight } from '@/lib/icons'
import { createMemo, For, Show } from 'solid-js'
import type { SettingSearchGroup, SettingSearchItem } from './settingsSearchIndex'
import { SettingsPageHeader } from './SettingsPageHeader'

interface SettingsSearchResultsProps {
  query: string
  groups: SettingSearchGroup[]
  activeIndex: number
  onHoverIndex: (index: number) => void
  onSelect: (item: SettingSearchItem) => void
  onClear: () => void
}

export function SettingsSearchResults(props: SettingsSearchResultsProps) {
  const flatItems = createMemo(() => props.groups.flatMap((group) => group.items))
  const totalCount = createMemo(() => flatItems().length)
  const subtitle = createMemo(() =>
    totalCount() === 0
      ? `No settings match "${props.query.trim()}".`
      : `${totalCount()} ${totalCount() === 1 ? 'setting' : 'settings'} matching "${props.query.trim()}".`
  )

  const indexOfItem = (item: SettingSearchItem): number =>
    flatItems().findIndex((candidate) => candidate.id === item.id)

  return (
    <div class="osp-root">
      <SettingsPageHeader title="Search results" subtitle={subtitle()} />

      <Show
        when={totalCount() > 0}
        fallback={
          <div class="osp-search-empty">
            <p>Try searching for theme, contrast, width, proxy, sandbox, or subagent.</p>
            <button type="button" class="osp-search-clear-btn" onClick={() => props.onClear()}>
              Clear search
            </button>
          </div>
        }
      >
        <div class="osp-search-results">
          <For each={props.groups}>
            {(group) => (
              <section class="osp-section">
                <h2 class="osp-section-head">{group.tabLabel}</h2>
                <div class="osp-card">
                  <For each={group.items}>
                    {(item) => {
                      const idx = createMemo(() => indexOfItem(item))
                      const isActive = createMemo(() => idx() === props.activeIndex)
                      return (
                        <button
                          type="button"
                          class={`osp-search-row${isActive() ? ' is-active' : ''}`}
                          onMouseEnter={() => {
                            if (idx() >= 0) props.onHoverIndex(idx())
                          }}
                          onClick={() => props.onSelect(item)}
                        >
                          <div class="osp-search-row-body">
                            <div class="osp-search-row-title">
                              <span>{item.title}</span>
                              <span class="osp-search-row-crumb">{item.sectionLabel}</span>
                            </div>
                            <div class="osp-row-desc">{item.description}</div>
                          </div>
                          <ChevronRight size={14} class="osp-search-row-chevron" />
                        </button>
                      )
                    }}
                  </For>
                </div>
              </section>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
