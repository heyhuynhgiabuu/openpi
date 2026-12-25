import { Check, ChevronLeft, ChevronRight, RotateCcw } from '@/lib/icons'
import { Show } from 'solid-js'
import type { ReviewItem, ReviewSource } from '../review/reviewCardHelpers'

export interface MobileDiffFooterProps {
  item: ReviewItem
  source: ReviewSource
  isSeen: boolean
  canStep: boolean
  onStep: (delta: number) => void
  onToggleSeen: () => void
  onKeep: (id: string) => void
  onRequestRevert: (id: string) => void
}

export function MobileDiffFooter(props: MobileDiffFooterProps) {
  return (
    <footer class="mobile-diff-bar">
      <button
        type="button"
        class="mobile-icon-btn"
        aria-label="Previous file"
        disabled={!props.canStep}
        onClick={() => props.onStep(-1)}
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <button
        type="button"
        class={`mobile-bar-btn${props.isSeen ? ' is-active' : ''}`}
        onClick={props.onToggleSeen}
      >
        <Check size={15} aria-hidden="true" />
        <span>{props.isSeen ? 'Seen' : 'Mark Seen'}</span>
      </button>
      <Show when={props.source === 'last-turn' && props.item.agentChange}>
        {(change) => (
          <>
            <button type="button" class="mobile-bar-btn" onClick={() => props.onKeep(change().id)}>
              Keep
            </button>
            <button
              type="button"
              class="mobile-bar-btn is-danger"
              onClick={() => props.onRequestRevert(change().id)}
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>Revert</span>
            </button>
          </>
        )}
      </Show>
      <button
        type="button"
        class="mobile-icon-btn"
        aria-label="Next file"
        disabled={!props.canStep}
        onClick={() => props.onStep(1)}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </footer>
  )
}
