import { type Accessor, createMemo, createSignal, createTrackedEffect } from 'solid-js'
import type { GitDiffState, ReviewItem, ReviewSource } from '../components/review/reviewCardHelpers'
import {
  backfillReviewDiffHash,
  classifyReviewItemSeen,
  computeReviewItemFingerprint,
  getReviewSeenMap,
  markAllReviewItemsSeen,
  markReviewPathSeen,
  syncReviewSeenForCwd,
  type ReviewSeenRecord,
  type ReviewSeenStatus,
  unmarkReviewPathSeen,
} from '../lib/reviewSeenState'

export const MAX_EAGER_SEEN_DIFF_RELOADS = 16

interface UseReviewSeenOptions {
  cwd: Accessor<string>
  source: Accessor<ReviewSource>
  items: Accessor<ReviewItem[]>
  gitDiffs: Accessor<Record<string, GitDiffState>>
  ensureGitDiff?: (path: string) => void
}

export function useReviewSeen(options: UseReviewSeenOptions) {
  const [unreviewedOnly, setUnreviewedOnly] = createSignal(false)

  const fingerprintsByPath = createMemo(() => {
    const diffs = options.gitDiffs()
    const map = new Map<string, ReviewSeenRecord>()
    for (const item of options.items()) {
      const diffState = diffs[item.path]
      const loaded = diffState?.status === 'loaded' ? diffState.diff : null
      map.set(item.path, computeReviewItemFingerprint(item, loaded))
    }
    return map
  })

  const seenMap = createMemo(() => getReviewSeenMap(options.cwd(), options.source()))

  createTrackedEffect(() => {
    const cwd = options.cwd()
    if (cwd) void syncReviewSeenForCwd(cwd)
  })

  const seenStatusFor = (path: string): ReviewSeenStatus => {
    const fp = fingerprintsByPath().get(path)
    return fp ? classifyReviewItemSeen(seenMap().get(path), fp) : 'new'
  }

  const visibleItems = createMemo(() =>
    unreviewedOnly()
      ? options.items().filter((item) => seenStatusFor(item.path) !== 'seen')
      : options.items()
  )

  const unreviewedCount = createMemo(
    () => options.items().filter((item) => seenStatusFor(item.path) !== 'seen').length
  )

  createTrackedEffect(() => {
    if (options.source() !== 'git') return
    const cwd = options.cwd()
    const source = options.source()
    const seen = seenMap()
    const diffs = options.gitDiffs()
    const canEagerReload =
      Boolean(options.ensureGitDiff) && seen.size <= MAX_EAGER_SEEN_DIFF_RELOADS
    for (const [path, fp] of fingerprintsByPath()) {
      if (fp.diffHash !== null) {
        backfillReviewDiffHash(cwd, source, path, fp)
      } else if (canEagerReload && !diffs[path]) {
        const record = seen.get(path)
        if (record && record.baseSig === fp.baseSig) {
          options.ensureGitDiff?.(path)
        }
      }
    }
  })

  const toggleSeen = (path: string) => {
    const fp = fingerprintsByPath().get(path)
    if (!fp) return
    if (seenStatusFor(path) === 'seen') unmarkReviewPathSeen(options.cwd(), options.source(), path)
    else markReviewPathSeen(options.cwd(), options.source(), path, fp)
  }

  const markAllSeen = () => {
    const entries = [...fingerprintsByPath()].map(([path, fingerprint]) => ({ path, fingerprint }))
    markAllReviewItemsSeen(options.cwd(), options.source(), entries)
  }

  const revealPath = (path: string) => {
    if (unreviewedOnly() && seenStatusFor(path) === 'seen') setUnreviewedOnly(false)
  }

  return {
    unreviewedOnly,
    setUnreviewedOnly,
    toggleUnreviewedOnly: () => setUnreviewedOnly((prev) => !prev),
    revealPath,
    seenStatusFor,
    visibleItems,
    unreviewedCount,
    toggleSeen,
    markAllSeen,
  }
}
