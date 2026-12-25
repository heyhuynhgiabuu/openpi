import { z } from 'zod'
import type { ReviewItem } from '../components/review/reviewCardHelpers'
import type { GitFileDiff } from './ipc'

export const REVIEW_SEEN_MAX_BUCKETS = 32
export const REVIEW_SEEN_MAX_PATHS_PER_BUCKET = 500

export const reviewSeenSourceSchema = z.enum(['git', 'last-turn'])
export type ReviewSeenSource = z.infer<typeof reviewSeenSourceSchema>

export interface ReviewSeenRecord {
  baseSig: string
  diffHash: string | null
}

export type ReviewSeenBucketMap = ReadonlyMap<string, ReadonlyMap<string, ReviewSeenRecord>>

export const reviewSeenRecordSchema = z.object({
  baseSig: z.string(),
  diffHash: z.string().nullable(),
})

export const reviewSeenEntrySchema = z
  .object({
    path: z.string().min(1).max(2048),
    baseSig: z.string().max(512),
    diffHash: z.string().max(128).nullable(),
  })
  .strict()

export type ReviewSeenEntry = z.infer<typeof reviewSeenEntrySchema>

export const reviewSeenBucketSnapshotSchema = z
  .object({
    cwd: z.string().min(1),
    source: reviewSeenSourceSchema,
    entries: z.array(reviewSeenEntrySchema),
    revision: z.number().int().nonnegative().optional(),
  })
  .strict()

export type ReviewSeenBucketSnapshot = z.infer<typeof reviewSeenBucketSnapshotSchema>

export interface ReviewSeenAPI {
  list(cwd: string, source?: ReviewSeenSource): Promise<ReviewSeenBucketSnapshot[]>
  mark(
    cwd: string,
    source: ReviewSeenSource,
    entries: ReadonlyArray<ReviewSeenEntry>
  ): Promise<ReviewSeenBucketSnapshot>
  unmark(cwd: string, source: ReviewSeenSource, path: string): Promise<ReviewSeenBucketSnapshot>
  clear(cwd: string, source?: ReviewSeenSource): Promise<void>
  onChanged(cb: (snapshot: ReviewSeenBucketSnapshot) => void): () => void
}

export function pruneReviewSeenBuckets(
  nextBuckets: Map<string, ReadonlyMap<string, ReviewSeenRecord>>,
  bucketUpdatedAt: Map<string, number>
): void {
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

export function capReviewSeenEntries(
  map: Map<string, ReviewSeenRecord>
): Map<string, ReviewSeenRecord> {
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

export function rememberSkippedBackfill(
  skippedBackfills: Set<string>,
  bfKey: string,
  maxEntries = 2_000
): void {
  if (skippedBackfills.has(bfKey)) return
  if (skippedBackfills.size >= maxEntries) {
    const oldest = skippedBackfills.values().next().value
    if (oldest) skippedBackfills.delete(oldest)
  }
  skippedBackfills.add(bfKey)
}

export function clearSkippedBackfillsForPaths(
  skippedBackfills: Set<string>,
  bucketKeyPrefix: string,
  paths: ReadonlyArray<string>
): void {
  if (paths.length === 0 || skippedBackfills.size === 0) return
  const bucketPrefix = `${bucketKeyPrefix}\0`
  const pathSet = new Set(paths)
  for (const key of [...skippedBackfills]) {
    if (!key.startsWith(bucketPrefix)) continue
    const rest = key.slice(bucketPrefix.length)
    const sep = rest.lastIndexOf('\0')
    if (sep > 0 && pathSet.has(rest.slice(0, sep))) skippedBackfills.delete(key)
  }
}

export function clearSkippedBackfillsForCwd(skippedBackfills: Set<string>, cwd: string): void {
  if (skippedBackfills.size === 0) return
  const cwdPrefix = `${cwd}\0`
  for (const key of [...skippedBackfills]) {
    if (key.startsWith(cwdPrefix)) skippedBackfills.delete(key)
  }
}

export function recordSyncedCwd(
  syncedCwds: Set<string>,
  cwd: string,
  maxBuckets = REVIEW_SEEN_MAX_BUCKETS
): void {
  syncedCwds.delete(cwd)
  syncedCwds.add(cwd)
  while (syncedCwds.size > maxBuckets) {
    const oldest = syncedCwds.values().next().value
    if (!oldest) break
    syncedCwds.delete(oldest)
  }
}

export function buildBucketsFromSnapshot(
  current: ReviewSeenBucketMap,
  key: string,
  entries: ReadonlyArray<ReviewSeenEntry>,
  bucketUpdatedAt: Map<string, number>,
  timestamp: number
): Map<string, ReadonlyMap<string, ReviewSeenRecord>> {
  const nextBuckets = new Map(current)
  if (entries.length === 0) {
    nextBuckets.delete(key)
    bucketUpdatedAt.delete(key)
    return nextBuckets
  }
  const nextMap = new Map<string, ReviewSeenRecord>()
  for (const entry of entries) {
    nextMap.set(entry.path, { baseSig: entry.baseSig, diffHash: entry.diffHash })
  }
  bucketUpdatedAt.set(key, timestamp)
  nextBuckets.set(key, capReviewSeenEntries(nextMap))
  pruneReviewSeenBuckets(nextBuckets, bucketUpdatedAt)
  return nextBuckets
}

export function upsertBucketEntries(
  current: ReviewSeenBucketMap,
  key: string,
  entries: ReadonlyArray<{ path: string; fingerprint: ReviewSeenRecord }>,
  bucketUpdatedAt: Map<string, number>,
  timestamp: number
): Map<string, ReadonlyMap<string, ReviewSeenRecord>> {
  bucketUpdatedAt.set(key, timestamp)
  const nextBuckets = new Map(current)
  const nextMap = new Map(current.get(key) ?? [])
  for (const entry of entries) {
    nextMap.delete(entry.path)
    nextMap.set(entry.path, entry.fingerprint)
  }
  nextBuckets.set(key, capReviewSeenEntries(nextMap))
  pruneReviewSeenBuckets(nextBuckets, bucketUpdatedAt)
  return nextBuckets
}

export function removeBucketEntry(
  current: ReviewSeenBucketMap,
  key: string,
  path: string,
  bucketUpdatedAt: Map<string, number>,
  timestamp: number
): Map<string, ReadonlyMap<string, ReviewSeenRecord>> | null {
  const existing = current.get(key)
  if (!existing || !existing.has(path)) return null
  const nextBuckets = new Map(current)
  const nextMap = new Map(existing)
  nextMap.delete(path)
  if (nextMap.size === 0) {
    nextBuckets.delete(key)
    bucketUpdatedAt.delete(key)
  } else {
    bucketUpdatedAt.set(key, timestamp)
    nextBuckets.set(key, nextMap)
  }
  return nextBuckets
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
): 'new' | 'updated' | 'seen' {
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
