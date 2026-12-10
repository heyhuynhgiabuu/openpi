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
    </header>
  )
}
