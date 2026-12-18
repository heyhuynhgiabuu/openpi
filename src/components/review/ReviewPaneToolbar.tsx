import { PanelRight } from '@/lib/icons'
import { Show } from 'solid-js'
import type { DiffStyle } from './reviewDiffRenderers'

export type ReviewSource = 'git' | 'last-turn'

export interface ReviewPaneToolbarProps {
  source: ReviewSource
  onSourceChange: (source: ReviewSource) => void
  lastTurnCount: number
  diffStyle: DiffStyle
  onDiffStyleChange: (style: DiffStyle) => void
  hasItems: boolean
  allCollapsed: boolean
  onToggleExpandAll: () => void
  onKeepAll: () => void
  onRevertAll: () => void
  unreviewedCount?: number
  unreviewedOnly?: boolean
  onToggleUnreviewedOnly?: () => void
  onMarkAllSeen?: () => void
  changesRailOpen?: boolean
  onToggleChangesRail?: () => void
  changeCount?: number | null
}

export function ReviewPaneToolbar(props: ReviewPaneToolbarProps) {
  return (
    <header class="review-pane-toolbar">
      <div class="review-toggle-group" role="group" aria-label="Review source">
        <button
          type="button"
          class={`review-toggle-btn${props.source === 'git' ? ' is-active' : ''}`}
          aria-pressed={props.source === 'git' ? 'true' : 'false'}
          onClick={() => props.onSourceChange('git')}
        >
          Git changes
        </button>
        <button
          type="button"
          class={`review-toggle-btn${props.source === 'last-turn' ? ' is-active' : ''}`}
          aria-pressed={props.source === 'last-turn' ? 'true' : 'false'}
          disabled={props.lastTurnCount === 0}
          onClick={() => props.onSourceChange('last-turn')}
        >
          Last turn{props.lastTurnCount > 0 ? ` (${props.lastTurnCount})` : ''}
        </button>
      </div>

      <div class="review-toolbar-spacer" />

      <div class="review-toggle-group" role="group" aria-label="Diff layout">
        <button
          type="button"
          class={`review-toggle-btn${props.diffStyle === 'unified' ? ' is-active' : ''}`}
          aria-pressed={props.diffStyle === 'unified' ? 'true' : 'false'}
          onClick={() => props.onDiffStyleChange('unified')}
        >
          Unified
        </button>
        <button
          type="button"
          class={`review-toggle-btn${props.diffStyle === 'split' ? ' is-active' : ''}`}
          aria-pressed={props.diffStyle === 'split' ? 'true' : 'false'}
          onClick={() => props.onDiffStyleChange('split')}
        >
          Split
        </button>
      </div>

      <Show when={props.hasItems}>
        <Show when={props.onToggleUnreviewedOnly}>
          {(onToggleUnreviewed) => (
            <button
              type="button"
              class={`review-toolbar-btn${props.unreviewedOnly ? ' is-active' : ''}`}
              aria-pressed={props.unreviewedOnly ? 'true' : 'false'}
              onClick={() => onToggleUnreviewed()()}
            >
              Unreviewed
              {(props.unreviewedCount ?? 0) > 0 ? ` (${props.unreviewedCount})` : ''}
            </button>
          )}
        </Show>
        <Show when={props.onMarkAllSeen}>
          {(onMarkAll) => (
            <button
              type="button"
              class="review-toolbar-btn"
              disabled={(props.unreviewedCount ?? 0) === 0}
              onClick={() => onMarkAll()()}
            >
              Mark all seen
            </button>
          )}
        </Show>
        <button type="button" class="review-toolbar-btn" onClick={props.onToggleExpandAll}>
          {props.allCollapsed ? 'Expand all' : 'Collapse all'}
        </button>
      </Show>

      <Show when={props.source === 'last-turn' && props.lastTurnCount > 0}>
        <button type="button" class="review-toolbar-btn" onClick={props.onKeepAll}>
          Keep all
        </button>
        <button type="button" class="review-toolbar-btn is-danger" onClick={props.onRevertAll}>
          Revert all
        </button>
      </Show>

      <Show when={props.onToggleChangesRail}>
        {(onToggle) => (
          <button
            type="button"
            class={`review-toolbar-btn review-rail-toggle${props.changesRailOpen ? ' is-active' : ''}`}
            aria-label="Toggle changes rail"
            aria-pressed={props.changesRailOpen ? 'true' : 'false'}
            title={props.changesRailOpen ? 'Hide Changes rail' : 'Show Changes rail'}
            onClick={() => onToggle()()}
          >
            <PanelRight size={14} strokeWidth={1.8} />
            <Show when={props.changeCount && props.changeCount > 0}>
              <span class="rp-badge">{props.changeCount}</span>
            </Show>
          </button>
        )}
      </Show>
    </header>
  )
}
