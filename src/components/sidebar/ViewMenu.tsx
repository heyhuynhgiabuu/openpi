/* oxlint-disable jsx-a11y/prefer-tag-over-role -- popover options are styled buttons with radio semantics, not form controls */
/**
 * ViewMenu — the sidebar's view options popover: session grouping, row sort
 * order, and the switch into the archived-sessions view. Choices persist via
 * `sidebar.group_by` / `sidebar.sort_by` prefs (validated on load, owned by
 * Sidebar).
 */
import { Archive, SlidersHorizontal } from '@/lib/icons'
import type { JSX } from '@solidjs/web'
import type { GroupMode } from '../../types/session'
import type { SidebarSortMode } from '../../lib/sidebarSections'
import { createSignal, For } from 'solid-js'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export interface ViewMenuProps {
  groupBy: GroupMode
  sortBy: SidebarSortMode
  onGroupBy: (mode: GroupMode) => void
  onSortBy: (mode: SidebarSortMode) => void
  onShowArchived: () => void
}

function RadioRow(props: {
  name: string
  options: { value: string; label: string }[]
  current: string
  onPick: (value: string) => void
}) {
  return (
    <div class="view-menu-row" role="radiogroup" aria-label={props.name}>
      <span class="view-menu-label">{props.name}</span>
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            role="radio"
            aria-checked={props.current === option.value ? 'true' : 'false'}
            class="view-menu-option"
            data-checked={props.current === option.value || undefined}
            onClick={() => props.onPick(option.value)}
          >
            {option.label}
          </button>
        )}
      </For>
    </div>
  )
}

export function ViewMenu(props: ViewMenuProps): JSX.Element {
  const [open, setOpen] = createSignal(false)
  const showArchived = () => {
    setOpen(false)
    props.onShowArchived()
  }
  return (
    <Popover open={open()} onOpenChange={setOpen} placement="bottom-start" gutter={6}>
      <PopoverTrigger class="sidebar-header-btn" title="View options" aria-label="View options">
        <SlidersHorizontal size={14} />
      </PopoverTrigger>
      <PopoverContent class="view-menu-popover">
        <RadioRow
          name="Group by"
          options={[
            { value: 'workspace', label: 'Workspace' },
            { value: 'time', label: 'Time' },
          ]}
          current={props.groupBy}
          onPick={(value) => props.onGroupBy(value === 'time' ? 'time' : 'workspace')}
        />
        <RadioRow
          name="Sort by"
          options={[
            { value: 'updated', label: 'Last updated' },
            { value: 'created', label: 'Created' },
          ]}
          current={props.sortBy}
          onPick={(value) => props.onSortBy(value === 'created' ? 'created' : 'updated')}
        />
        <hr class="view-menu-sep" />
        <button type="button" class="view-menu-item" onClick={showArchived}>
          <Archive size={13} />
          Archived sessions
        </button>
      </PopoverContent>
    </Popover>
  )
}
