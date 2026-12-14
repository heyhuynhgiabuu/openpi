import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it } from 'vitest'
import { DiffTruncatedNote } from '../src/components/git/DiffTruncatedNote'
import { GitHunkActions } from '../src/components/git/GitHunkActions'
import type { GitFileDiff } from '../src/lib/ipc'

/** Two hunks, the first of which removes a markdown rule (content `--- `). */
const RAW_PATCH = [
  'diff --git a/README.md b/README.md',
  'index 1111111..2222222 100644',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1,5 +1,4 @@',
  ' title',
  '',
  '---- ',
  '-old line',
  '+new line',
  ' after',
  '@@ -10,3 +9,3 @@',
  '-second hunk out',
  '+second hunk in',
  ' tail',
].join('\n')

const diff: GitFileDiff = {
  path: 'README.md',
  rawPatch: RAW_PATCH,
  totalAdded: 2,
  totalRemoved: 3,
  isNew: false,
  isDeleted: false,
}

const noop = () => undefined

function renderActions(overrideDiff: GitFileDiff = diff) {
  return render(() => (
    <GitHunkActions
      diff={overrideDiff}
      scope="unstaged"
      onStageFile={noop}
      onUnstageFile={noop}
      onRevertFile={noop}
      onStageHunk={noop}
      onUnstageHunk={noop}
      onRevertHunk={noop}
      isStaged={false}
    />
  ))
}

afterEach(cleanup)

describe('GitHunkActions per-hunk counts', () => {
  /** One entry per rendered hunk row, in display order. */
  const rowCounts = (container: HTMLElement): string[] =>
    [...container.querySelectorAll('.git-hunk-item')].map(
      (row) => row.querySelector('.git-hunk-lines-count')?.textContent ?? ''
    )

  it('counts a removed markdown rule in the hunk that contains it', () => {
    const { getByTitle, container } = renderActions()

    fireEvent.click(getByTitle('Expand hunks'))
    flush()

    // Read per row: a swapped pairing of hunks and counts would still satisfy a
    // text-only query, and the sum below is order-independent.
    // First hunk: `---- ` is content `--- `, so it counts like `-old line`.
    expect(rowCounts(container)).toEqual(['+1/-2', '+1/-1'])
  })

  it('adds up to the totals the pane header shows', () => {
    const { getByTitle, container } = renderActions()

    fireEvent.click(getByTitle('Expand hunks'))
    flush()

    const sums = rowCounts(container).reduce(
      (total, text) => {
        const [added, removed] = text.replace('+', '').split('/-').map(Number)
        return { added: total.added + added, removed: total.removed + removed }
      },
      { added: 0, removed: 0 }
    )

    expect(sums).toEqual({ added: diff.totalAdded, removed: diff.totalRemoved })
  })

  it('hides per-hunk controls on truncated diffs while keeping file-level actions', () => {
    const { queryByTitle, queryByText, getByTitle } = renderActions({
      ...diff,
      truncatedFromBytes: 600_000,
    })

    expect(queryByTitle('Expand hunks')).toBeNull()
    expect(queryByText(/hunks/)).toBeNull()
    expect(getByTitle('Stage entire file')).toBeTruthy()
    expect(getByTitle('Revert entire file (discard working tree changes)')).toBeTruthy()
  })
})

describe('DiffTruncatedNote copy', () => {
  it('distinguishes untracked files from tracked/staged/branch diffs', () => {
    const untracked = render(() => <DiffTruncatedNote bytes={600 * 1024} />)
    expect(untracked.container.textContent).toContain('Staging adds the whole file.')

    const tracked = render(() => <DiffTruncatedNote bytes={600 * 1024} kind="diff" />)
    expect(tracked.container.textContent).toContain("Showing the start of this 600 KB file's diff.")
    expect(tracked.container.textContent).not.toContain('Staging adds the whole file.')
  })
})
