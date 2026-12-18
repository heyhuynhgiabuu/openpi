import { createSignal } from 'solid-js'
import type { ReviewItem, ReviewSource } from '../components/review/reviewCardHelpers'
import type { GitFileDiff } from './ipc'
import {
  createReviewSeenPersister,
  loadPersistedReviewSeen,
  REVIEW_SEEN_MAX_BUCKETS,
  REVIEW_SEEN_MAX_PATHS_PER_BUCKET,
  type ReviewSeenBucketMap,
  type ReviewSeenRecord,
} from './reviewSeenStorage'

export type { ReviewSeenRecord }
export type ReviewSeenStatus = 'new' | 'updated' | 'seen'

const initialHydrated = loadPersistedReviewSeen()
let latestBuckets = new Map<string, ReadonlyMap<string, ReviewSeenRecord>>(initialHydrated.buckets)
const [seenBuckets, setSeenBuckets] = createSignal<ReviewSeenBucketMap>(latestBuckets)
const bucketUpdatedAt = new Map<string, number>(initialHydrated.timestamps)
let clockSeq = 0

function nextTimestamp(): number {
  clockSeq += 1
  return Date.now() * 1_000 + (clockSeq % 1_000)
}

const persister = createReviewSeenPersister(() => ({
  buckets: latestBuckets,
  timestamps: bucketUpdatedAt,
}))

function commitBuckets(next: Map<string, ReadonlyMap<string, ReviewSeenRecord>>): void {
  latestBuckets = next
  setSeenBuckets(next)
}

function pruneInMemoryBuckets(nextBuckets: Map<string, ReadonlyMap<string, ReviewSeenRecord>>) {
  if (nextBuckets.size <= REVIEW_SEEN_MAX_BUCKETS) return
  const keysByAge = [...nextBuckets.keys()].sort(
    (a, b) => (bucketUpdatedAt.get(a) ?? 0) - (bucketUpdatedAt.get(b) ?? 0)
  )
  const excess = nextBuckets.size - REVIEW_SEEN_MAX_BUCKETS
  for (let i = 0; i < excess; i += 1) {
    const oldest = keysByAge[i]
    if (!oldest) continue
    nextBuckets.delete(oldest)
    bucketUpdatedAt.delete(oldest)
  }
}

function capBucketEntries(map: Map<string, ReviewSeenRecord>): Map<string, ReviewSeenRecord> {
  if (map.size <= REVIEW_SEEN_MAX_PATHS_PER_BUCKET) return map
  const excess = map.size - REVIEW_SEEN_MAX_PATHS_PER_BUCKET
  let removed = 0
  for (const key of map.keys()) {
    if (removed >= excess) break
    map.delete(key)
    removed += 1
  }
  return map
}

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
  bucketUpdatedAt.set(key, nextTimestamp())
  const nextBuckets = new Map(latestBuckets)
  const nextMap = new Map(latestBuckets.get(key) ?? [])
  // Re-insert so recently touched paths stay at the tail of insertion order.
  nextMap.delete(path)
  nextMap.set(path, fingerprint)
  nextBuckets.set(key, capBucketEntries(nextMap))
  pruneInMemoryBuckets(nextBuckets)
  commitBuckets(nextBuckets)
  persister.schedule()
}

export function unmarkReviewPathSeen(cwd: string, source: ReviewSource, path: string): void {
  const key = bucketKey(cwd, source)
  const existing = latestBuckets.get(key)
  if (!existing || !existing.has(path)) return
  const nextBuckets = new Map(latestBuckets)
  const nextMap = new Map(existing)
  nextMap.delete(path)
  if (nextMap.size === 0) {
    nextBuckets.delete(key)
    bucketUpdatedAt.delete(key)
  } else {
    bucketUpdatedAt.set(key, nextTimestamp())
    nextBuckets.set(key, nextMap)
  }
  commitBuckets(nextBuckets)
  persister.schedule()
}

export function markAllReviewItemsSeen(
  cwd: string,
  source: ReviewSource,
  entries: ReadonlyArray<{ path: string; fingerprint: ReviewSeenRecord }>
): void {
  if (entries.length === 0) return
  const key = bucketKey(cwd, source)
  bucketUpdatedAt.set(key, nextTimestamp())
  const nextBuckets = new Map(latestBuckets)
  const nextMap = new Map(latestBuckets.get(key) ?? [])
  for (const entry of entries) {
    nextMap.delete(entry.path)
    nextMap.set(entry.path, entry.fingerprint)
  }
  nextBuckets.set(key, capBucketEntries(nextMap))
  pruneInMemoryBuckets(nextBuckets)
  commitBuckets(nextBuckets)
  persister.schedule()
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
  const existing = latestBuckets.get(key)?.get(path)
  if (!existing || existing.diffHash !== null || existing.baseSig !== fingerprint.baseSig) return
  markReviewPathSeen(cwd, source, path, fingerprint)
}

export function flushReviewSeenPersistence(): void {
  persister.flush()
}

export function hydrateReviewSeenFromStorage(): void {
  const hydrated = loadPersistedReviewSeen()
  bucketUpdatedAt.clear()
  for (const [k, ts] of hydrated.timestamps) bucketUpdatedAt.set(k, ts)
  commitBuckets(new Map(hydrated.buckets))
}

export function resetReviewSeenStore(): void {
  persister.clear()
  bucketUpdatedAt.clear()
  commitBuckets(new Map())
}
