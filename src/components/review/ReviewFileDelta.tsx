import { Show } from 'solid-js'

interface DeltaCounts {
  added: number
  removed: number
  /** Present on Git items; the loaded-diff fallback applies only to untracked (`?`). */
  gitFile?: { status: string }
}

/**
 * `+N −N` on a review card. Git has no line counts for an untracked file, so once its diff is
 * loaded those counts stand in. Only for untracked files: a rename also reads 0/0 from status,
 * but its single-path diff counts the whole file as added. Zero sides are hidden, as in the Git
 * panel's file rows.
 */
export function ReviewFileDelta(props: {
  item: DeltaCounts
  loadedDiff?: { totalAdded: number; totalRemoved: number } | null
}) {
  const counts = (): DeltaCounts => {
    const { item, loadedDiff } = props
    if (item.gitFile?.status === '?' && item.added === 0 && item.removed === 0 && loadedDiff) {
      return { added: loadedDiff.totalAdded, removed: loadedDiff.totalRemoved }
    }
    return item
  }
  return (
    <Show when={counts().added > 0 || counts().removed > 0}>
      <span class="review-file-delta">
        <Show when={counts().added > 0}>
          <span class="git-delta-add">+{counts().added}</span>
        </Show>
        <Show when={counts().added > 0 && counts().removed > 0}> </Show>
        <Show when={counts().removed > 0}>
          <span class="git-delta-rem">−{counts().removed}</span>
        </Show>
      </span>
    </Show>
  )
}
