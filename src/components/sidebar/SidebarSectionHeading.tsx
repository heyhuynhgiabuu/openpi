/**
 * SidebarSectionHeading — Devin-style section heading: icon, title-case label,
 * muted count, and a collapse chevron that appears on hover (always shown
 * while collapsed). Extra controls (e.g. the Recent grouping toggle) render
 * as hover-only trailing buttons.
 */
import { ChevronDown, ChevronRight, CircleAlert, Clock3, Pin } from '@/lib/icons'
import type { JSX } from '@solidjs/web'
import { Match, Show, Switch } from 'solid-js'
import type { SidebarSection } from '../../lib/sidebarSections'

interface Props {
  section: SidebarSection
  collapsed: boolean
  onToggle: () => void
  /** Hover-only trailing controls (e.g. the Recent grouping toggle). */
  children?: JSX.Element
}

export function SidebarSectionHeading(props: Props) {
  return (
    <div class="sidebar-section-heading" data-collapsed={props.collapsed || undefined}>
      <button
        type="button"
        class="sidebar-section-toggle"
        aria-expanded={props.collapsed ? 'false' : 'true'}
        onClick={() => props.onToggle()}
      >
        <Switch>
          <Match when={props.section.key === 'attention'}>
            <CircleAlert size={13} class="sidebar-section-icon is-attention" />
          </Match>
          <Match when={props.section.key === 'pinned'}>
            <Pin size={13} class="sidebar-section-icon" />
          </Match>
          <Match when={props.section.key === 'recent'}>
            <Clock3 size={13} class="sidebar-section-icon" />
          </Match>
        </Switch>
        <span class="sidebar-section-label">{props.section.label}</span>
        <Show when={props.section.key !== 'recent'}>
          <span class="sidebar-section-count">{props.section.count}</span>
        </Show>
        <span class="sidebar-section-chevron" aria-hidden="true">
          <Show when={props.collapsed} fallback={<ChevronDown size={12} />}>
            <ChevronRight size={12} />
          </Show>
        </span>
      </button>
      <span class="sidebar-section-trailing">{props.children}</span>
    </div>
  )
}
