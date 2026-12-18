import { z } from 'zod'

export const REVIEW_SEEN_STORAGE_KEY = 'openpi:review-seen:v1'
export const REVIEW_SEEN_MAX_BUCKETS = 32
export const REVIEW_SEEN_MAX_PATHS_PER_BUCKET = 500
export const REVIEW_SEEN_PERSIST_DELAY_MS = 150

export interface ReviewSeenRecord {
  baseSig: string
  diffHash: string | null
}

export type ReviewSeenBucketMap = ReadonlyMap<string, ReadonlyMap<string, ReviewSeenRecord>>

const reviewSeenRecordSchema = z.object({
  baseSig: z.string(),
  diffHash: z.string().nullable(),
})

const persistedBucketSchema = z.object({
  key: z.string().min(1),
  updatedAt: z.number().finite(),
  entries: z.array(z.tuple([z.string().min(1), reviewSeenRecordSchema])),
})

const persistedReviewSeenSchema = z.object({
  version: z.literal(1),
  buckets: z.array(persistedBucketSchema),
})

type PersistedBucket = z.infer<typeof persistedBucketSchema>

export interface ReviewSeenHydratedState {
  buckets: Map<string, Map<string, ReviewSeenRecord>>
  timestamps: Map<string, number>
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function trimReviewSeenBuckets(
  buckets: ReviewSeenBucketMap,
  timestamps: ReadonlyMap<string, number>,
  maxBuckets = REVIEW_SEEN_MAX_BUCKETS,
  maxPaths = REVIEW_SEEN_MAX_PATHS_PER_BUCKET
): PersistedBucket[] {
  const ordered: PersistedBucket[] = []
  for (const [key, map] of buckets) {
    if (map.size === 0) continue
    const allEntries = [...map.entries()]
    const bounded = allEntries.length > maxPaths ? allEntries.slice(-maxPaths) : allEntries
    ordered.push({
      key,
      updatedAt: timestamps.get(key) ?? 0,
      entries: bounded,
    })
  }
  ordered.sort((a, b) => b.updatedAt - a.updatedAt)
  return ordered.length > maxBuckets ? ordered.slice(0, maxBuckets) : ordered
}

export function loadPersistedReviewSeen(): ReviewSeenHydratedState {
  const buckets = new Map<string, Map<string, ReviewSeenRecord>>()
  const timestamps = new Map<string, number>()
  const storage = getStorage()
  if (!storage) return { buckets, timestamps }

  let raw: string | null = null
  try {
    raw = storage.getItem(REVIEW_SEEN_STORAGE_KEY)
  } catch {
    return { buckets, timestamps }
  }
  if (!raw) return { buckets, timestamps }

  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return { buckets, timestamps }
  }
  const parsed = persistedReviewSeenSchema.safeParse(decoded)
  if (!parsed.success) return { buckets, timestamps }

  const sorted = [...parsed.data.buckets]
    .filter((b) => b.entries.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, REVIEW_SEEN_MAX_BUCKETS)

  for (const bucket of sorted) {
    const trimmed =
      bucket.entries.length > REVIEW_SEEN_MAX_PATHS_PER_BUCKET
        ? bucket.entries.slice(-REVIEW_SEEN_MAX_PATHS_PER_BUCKET)
        : bucket.entries
    buckets.set(bucket.key, new Map(trimmed))
    timestamps.set(bucket.key, bucket.updatedAt)
  }
  return { buckets, timestamps }
}

export function savePersistedReviewSeen(
  buckets: ReviewSeenBucketMap,
  timestamps: ReadonlyMap<string, number>
): void {
  const storage = getStorage()
  if (!storage) return

  let list = trimReviewSeenBuckets(buckets, timestamps)
  if (list.length === 0) {
    try {
      storage.removeItem(REVIEW_SEEN_STORAGE_KEY)
    } catch {
      // Storage unavailable or blocked.
    }
    return
  }

  while (list.length > 0) {
    try {
      storage.setItem(REVIEW_SEEN_STORAGE_KEY, JSON.stringify({ version: 1, buckets: list }))
      return
    } catch {
      if (list.length === 1) return
      list = list.slice(0, Math.max(1, Math.floor(list.length / 2)))
    }
  }
}

export interface ReviewSeenPersister {
  schedule(): void
  flush(): void
  clear(): void
}

export function createReviewSeenPersister(
  getState: () => { buckets: ReviewSeenBucketMap; timestamps: ReadonlyMap<string, number> }
): ReviewSeenPersister {
  let timer: ReturnType<typeof setTimeout> | null = null
  let dirty = false

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!dirty) return
    dirty = false
    const state = getState()
    savePersistedReviewSeen(state.buckets, state.timestamps)
  }

  if (typeof window !== 'undefined') {
    window.addEventListener?.('pagehide', flush)
  }

  return {
    schedule() {
      dirty = true
      if (timer !== null) return
      timer = setTimeout(flush, REVIEW_SEEN_PERSIST_DELAY_MS)
    },
    flush,
    clear() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      dirty = false
      const storage = getStorage()
      if (!storage) return
      try {
        storage.removeItem(REVIEW_SEEN_STORAGE_KEY)
      } catch {
        // Storage unavailable.
      }
    },
  }
}
