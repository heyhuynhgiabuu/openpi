import { createSignal, untrack } from 'solid-js'
import type { ReviewItem, ReviewSource } from '../components/review/reviewCardHelpers'
import type { GitFileDiff } from './ipc'

export type ReviewSeenStatus = 'new' | 'updated' | 'seen'

export interface ReviewSeenRecord {
  baseSig: string
  diffHash: string | null
}

type ReviewSeenStoreMap = ReadonlyMap<string, ReadonlyMap<string, ReviewSeenRecord>>

const [seenBuckets, setSeenBuckets] = createSignal<ReviewSeenStoreMap>(new Map())

function bucketKey(cwd: string, source: ReviewSource): string {
  return `${cwd}\0${source}`
}

/** Fast deterministic FNV-1a 32-bit hex digest for diff change fingerprinting. */
export function hashReviewText(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function computeReviewItemFingerprint(
  item: ReviewItem,
  loadedGitDiff: GitFileDiff | null
): ReviewSeenRecord {
  if (item.kind === 'agent') {
    const change = item.agentChange
    const baseSig = `agent:${item.statusLabel}:${item.added}:${item.removed}:${change?.id ?? ''}`
    const diffText = change?.diff ?? `${change?.beforeContent ?? ''}\0${change?.afterContent ?? ''}`
    return { baseSig, diffHash: hashReviewText(diffText) }
  }

  const stagedFlag = item.gitFile?.staged ? 1 : 0
  const baseSig = `git:${item.statusLabel}:${item.added}:${item.removed}:${stagedFlag}`
  if (!loadedGitDiff) return { baseSig, diffHash: null }
  const diffPayload =
    loadedGitDiff.rawPatch || `${loadedGitDiff.oldContent ?? ''}\0${loadedGitDiff.newContent ?? ''}`
  return { baseSig, diffHash: hashReviewText(diffPayload) }
}

/**
 * Classify a review item against the last seen snapshot.
 * Handles lazy Git diffs asymmetrically: expanding a file that was marked seen while
 * collapsed (`record.diffHash === null`) does NOT falsely mark it `updated`.
 */
export function classifyReviewItemSeen(
  record: ReviewSeenRecord | undefined,
  current: ReviewSeenRecord
): ReviewSeenStatus {
  if (!record) return 'new'
  if (record.baseSig !== current.baseSig) return 'updated'
  if (
    record.diffHash !== null &&
    current.diffHash !== null &&
    record.diffHash !== current.diffHash
  ) {
    return 'updated'
  }
  return 'seen'
}

export function getReviewSeenMap(
  cwd: string,
  source: ReviewSource
): ReadonlyMap<string, ReviewSeenRecord> {
  return seenBuckets().get(bucketKey(cwd, source)) ?? new Map()
}

export function markReviewPathSeen(
  cwd: string,
  source: ReviewSource,
  path: string,
  fingerprint: ReviewSeenRecord
): void {
  const key = bucketKey(cwd, source)
  setSeenBuckets((prev) => {
    const nextBuckets = new Map(prev)
    const nextMap = new Map(prev.get(key) ?? [])
    nextMap.set(path, fingerprint)
    nextBuckets.set(key, nextMap)
    return nextBuckets
  })
}

export function unmarkReviewPathSeen(cwd: string, source: ReviewSource, path: string): void {
  const key = bucketKey(cwd, source)
  setSeenBuckets((prev) => {
    const existing = prev.get(key)
    if (!existing || !existing.has(path)) return prev
    const nextBuckets = new Map(prev)
    const nextMap = new Map(existing)
    nextMap.delete(path)
    nextBuckets.set(key, nextMap)
    return nextBuckets
  })
}

export function markAllReviewItemsSeen(
  cwd: string,
  source: ReviewSource,
  entries: ReadonlyArray<{ path: string; fingerprint: ReviewSeenRecord }>
): void {
  if (entries.length === 0) return
  const key = bucketKey(cwd, source)
  setSeenBuckets((prev) => {
    const nextBuckets = new Map(prev)
    const nextMap = new Map(prev.get(key) ?? [])
    for (const entry of entries) {
      nextMap.set(entry.path, entry.fingerprint)
    }
    nextBuckets.set(key, nextMap)
    return nextBuckets
  })
}

/**
 * Quietly fill in `diffHash` once a previously-collapsed seen Git diff finishes loading
 * with the same `baseSig`, so subsequent same-line-count content edits register as `updated`.
 */
export function backfillReviewDiffHash(
  cwd: string,
  source: ReviewSource,
  path: string,
  fingerprint: ReviewSeenRecord
): void {
  if (fingerprint.diffHash === null) return
  const key = bucketKey(cwd, source)
  const existing = untrack(seenBuckets).get(key)?.get(path)
  if (!existing || existing.diffHash !== null || existing.baseSig !== fingerprint.baseSig) return
  markReviewPathSeen(cwd, source, path, fingerprint)
}

export function resetReviewSeenStore(): void {
  setSeenBuckets(new Map())
}
