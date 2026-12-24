import { z } from 'zod'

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

/** Fast deterministic FNV-1a 32-bit hex digest for diff change fingerprinting. */
export function hashReviewText(value: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
