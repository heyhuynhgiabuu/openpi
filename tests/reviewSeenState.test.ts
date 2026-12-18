import { flush } from 'solid-js'
import { afterEach, describe, expect, it } from 'vitest'
import type { ReviewItem } from '../src/components/review/reviewCardHelpers'
import type { GitFileDiff } from '../src/lib/ipc'
import {
  backfillReviewDiffHash,
  classifyReviewItemSeen,
  computeReviewItemFingerprint,
  getReviewSeenMap,
  markAllReviewItemsSeen,
  markReviewPathSeen,
  resetReviewSeenStore,
  unmarkReviewPathSeen,
} from '../src/lib/reviewSeenState'

afterEach(() => {
  resetReviewSeenStore()
  flush()
})

function gitItem(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id: 'git:src/a.ts',
    path: 'src/a.ts',
    statusLabel: 'Modified',
    added: 3,
    removed: 1,
    kind: 'git',
    gitFile: { path: 'src/a.ts', status: 'M', staged: false, added: 3, removed: 1 },
    ...overrides,
  }
}

function makeGitDiff(rawPatch: string): GitFileDiff {
  return {
    path: 'src/a.ts',
    oldContent: 'a',
    newContent: 'b',
    rawPatch,
    isNew: false,
    isDeleted: false,
    totalAdded: 3,
    totalRemoved: 1,
  }
}

describe('reviewSeenState', () => {
  it('marks unseen items as new, seen items as seen, and avoids false updated on lazy git diff load', () => {
    const item = gitItem()
    const collapsedFp = computeReviewItemFingerprint(item, null)
    expect(classifyReviewItemSeen(undefined, collapsedFp)).toBe('new')

    markReviewPathSeen('/repo', 'git', item.path, collapsedFp)
    flush()
    const seenRec = getReviewSeenMap('/repo', 'git').get(item.path)
    expect(classifyReviewItemSeen(seenRec, collapsedFp)).toBe('seen')

    // Expanding later loads the diff with the same baseSig -> MUST stay 'seen'!
    const loadedFp = computeReviewItemFingerprint(item, makeGitDiff('@@ -1 +1 @@\n-old\n+new'))
    expect(classifyReviewItemSeen(seenRec, loadedFp)).toBe('seen')

    // Backfilling diffHash lets subsequent same-line-count edits detect 'updated'.
    backfillReviewDiffHash('/repo', 'git', item.path, loadedFp)
    flush()
    const backfilledRec = getReviewSeenMap('/repo', 'git').get(item.path)
    const editedSameCountsFp = computeReviewItemFingerprint(
      item,
      makeGitDiff('@@ -1 +1 @@\n-old\n+newer')
    )
    expect(classifyReviewItemSeen(backfilledRec, editedSameCountsFp)).toBe('updated')
  })

  it('detects baseSig changes, supports markAllSeen and unmarkReviewPathSeen', () => {
    const item = gitItem()
    const fp1 = computeReviewItemFingerprint(item, null)
    markAllReviewItemsSeen('/repo', 'git', [{ path: item.path, fingerprint: fp1 }])
    flush()
    expect(classifyReviewItemSeen(getReviewSeenMap('/repo', 'git').get(item.path), fp1)).toBe(
      'seen'
    )

    const itemUpdated = gitItem({ added: 5 })
    const fp2 = computeReviewItemFingerprint(itemUpdated, null)
    expect(classifyReviewItemSeen(getReviewSeenMap('/repo', 'git').get(item.path), fp2)).toBe(
      'updated'
    )

    unmarkReviewPathSeen('/repo', 'git', item.path)
    flush()
    expect(classifyReviewItemSeen(getReviewSeenMap('/repo', 'git').get(item.path), fp2)).toBe('new')
  })
})
