import { FilePen } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import type { AgentReviewChange } from '../../lib/ipc'

interface TurnDiffPillProps {
  changes: readonly AgentReviewChange[]
  onOpenReview: () => void
}

export function TurnDiffPill(props: TurnDiffPillProps) {
  const stats = createMemo(() => {
    let added = 0
    let removed = 0
    for (const change of props.changes) {
      added += change.totalAdded
      removed += change.totalRemoved
    }
    return { count: props.changes.length, added, removed }
  })

  return (
    <Show when={stats().count > 0}>
      <div class="turn-diff-pill" role="region" aria-label="Last turn file changes">
        <div class="turn-diff-pill-summary">
          <span class="turn-diff-pill-count">
            {stats().count} {stats().count === 1 ? 'file' : 'files'} changed
          </span>
          <Show when={stats().added > 0}>
            <span class="turn-diff-pill-added">+{stats().added}</span>
          </Show>
          <Show when={stats().removed > 0}>
            <span class="turn-diff-pill-removed">-{stats().removed}</span>
          </Show>
        </div>
        <button type="button" class="turn-diff-pill-btn" onClick={props.onOpenReview}>
          <FilePen size={13} />
          <span>Review</span>
        </button>
      </div>
    </Show>
  )
}
