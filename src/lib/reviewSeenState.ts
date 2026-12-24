import { createSignal } from 'solid-js'
import type { ReviewItem, ReviewSource } from '../components/review/reviewCardHelpers'
import type { GitFileDiff } from './ipc'
import {
  capReviewSeenEntries,
  hashReviewText,
  pruneReviewSeenBuckets,
  REVIEW_SEEN_MAX_BUCKETS,
  REVIEW_SEEN_MAX_PATHS_PER_BUCKET,
  type ReviewSeenAPI,
  type ReviewSeenBucketMap,
  type ReviewSeenBucketSnapshot,
  type ReviewSeenRecord,
} from './reviewSeenStorage'

export { hashReviewText, type ReviewSeenRecord }
export type ReviewSeenStatus = 'new' | 'updated' | 'seen'

let latestBuckets = new Map<string, ReadonlyMap<string, ReviewSeenRecord>>()
const [seenBuckets, setSeenBuckets] = createSignal<ReviewSeenBucketMap>(latestBuckets)
const bucketUpdatedAt = new Map<string, number>()
const bucketEpoch = new Map<string, number>()
const localMutationEpoch = new Map<string, number>()
const bucketQueue = new Map<string, Promise<void>>()
const syncedCwds = new Set<string>()
let boundBackend: ReviewSeenAPI | null = null
let clockSeq = 0

function nextTimestamp(): number {
  clockSeq += 1
  return Date.now() * 1_000 + (clockSeq % 1_000)
}

function getBackend(): ReviewSeenAPI | null {
  if (boundBackend) return boundBackend
  if (typeof window !== 'undefined') return window.openpi?.reviewSeen ?? null
  return null
}

function bumpEpoch(key: string): number {
  const next = (bucketEpoch.get(key) ?? 0) + 1
  bucketEpoch.set(key, next)
  return next
}

function commitBuckets(next: Map<string, ReadonlyMap<string, ReviewSeenRecord>>): void {
  latestBuckets = next
  setSeenBuckets(next)
}

function bucketKey(cwd: string, source: ReviewSource): string {
  return `${cwd}\0${source}`
}

export function applyReviewSeenSnapshot(snapshot: ReviewSeenBucketSnapshot): void {
  const key = bucketKey(snapshot.cwd, snapshot.source)
  bumpEpoch(key)
  const nextBuckets = new Map(latestBuckets)
  if (snapshot.entries.length === 0) {
    nextBuckets.delete(key)
    bucketUpdatedAt.delete(key)
  } else {
    const nextMap = new Map<string, ReviewSeenRecord>()
    for (const entry of snapshot.entries) {
      nextMap.set(entry.path, { baseSig: entry.baseSig, diffHash: entry.diffHash })
    }
    bucketUpdatedAt.set(key, nextTimestamp())
    nextBuckets.set(key, capReviewSeenEntries(nextMap))
    pruneReviewSeenBuckets(nextBuckets, bucketUpdatedAt)
  }
  commitBuckets(nextBuckets)
}

function applyIfEpochCurrent(
  key: string,
  sentEpoch: number,
  snapshot: ReviewSeenBucketSnapshot
): void {
  if ((bucketEpoch.get(key) ?? 0) !== sentEpoch) return
  applyReviewSeenSnapshot(snapshot)
}

function bumpLocalEpoch(key: string): number {
  bumpEpoch(key)
  const next = (localMutationEpoch.get(key) ?? 0) + 1
  localMutationEpoch.set(key, next)
  return next
}

function enqueueBucketOp(
  cwd: string,
  key: string,
  sentLocalEpoch: number,
  run: () => Promise<ReviewSeenBucketSnapshot>
): void {
  const prev = bucketQueue.get(key) ?? Promise.resolve()
  const next = prev
    .then(async () => {
      const snapshot = await run()
      if ((localMutationEpoch.get(key) ?? 0) === sentLocalEpoch) applyReviewSeenSnapshot(snapshot)
    })
    .catch(() => {
      void syncReviewSeenForCwd(cwd)
    })
    .finally(() => {
      if (bucketQueue.get(key) === next) bucketQueue.delete(key)
    })
  bucketQueue.set(key, next)
}

export async function syncReviewSeenForCwd(cwd: string): Promise<void> {
  if (!cwd) return
  const backend = getBackend()
  if (!backend) return
  syncedCwds.delete(cwd)
  syncedCwds.add(cwd)
  while (syncedCwds.size > REVIEW_SEEN_MAX_BUCKETS) {
    const oldest = syncedCwds.values().next().value
    if (!oldest) break
    syncedCwds.delete(oldest)
  }
  const gitKey = bucketKey(cwd, 'git')
  const lastTurnKey = bucketKey(cwd, 'last-turn')
  const epochs = {
    git: bucketEpoch.get(gitKey) ?? 0,
    'last-turn': bucketEpoch.get(lastTurnKey) ?? 0,
  }
  try {
    const snapshots = await backend.list(cwd)
    for (const snap of snapshots) {
      const key = bucketKey(snap.cwd, snap.source)
      applyIfEpochCurrent(key, epochs[snap.source], snap)
    }
  } catch {
    // Keep in-memory state; next resync or cwd switch will retry.
  }
}

export function attachReviewSeenBackend(
  backend: ReviewSeenAPI | undefined,
  subscribeResync?: (cb: () => void) => () => void
): () => void {
  if (!backend) return () => undefined
  boundBackend = backend
  const stopChanged = backend.onChanged((snapshot) => applyReviewSeenSnapshot(snapshot))
  const stopResync = subscribeResync
    ? subscribeResync(() => {
        for (const cwd of [...syncedCwds]) void syncReviewSeenForCwd(cwd)
      })
    : () => undefined
  return () => {
    stopChanged()
    stopResync()
    if (boundBackend === backend) boundBackend = null
  }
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
  const sentEpoch = bumpLocalEpoch(key)
  bucketUpdatedAt.set(key, nextTimestamp())
  const nextBuckets = new Map(latestBuckets)
  const nextMap = new Map(latestBuckets.get(key) ?? [])
  nextMap.delete(path)
  nextMap.set(path, fingerprint)
  nextBuckets.set(key, capReviewSeenEntries(nextMap))
  pruneReviewSeenBuckets(nextBuckets, bucketUpdatedAt)
  commitBuckets(nextBuckets)
  const backend = getBackend()
  if (backend) {
    enqueueBucketOp(cwd, key, sentEpoch, () =>
      backend.mark(cwd, source, [
        { path, baseSig: fingerprint.baseSig, diffHash: fingerprint.diffHash },
      ])
    )
  }
}

export function unmarkReviewPathSeen(cwd: string, source: ReviewSource, path: string): void {
  const key = bucketKey(cwd, source)
  const existing = latestBuckets.get(key)
  if (!existing || !existing.has(path)) return
  const sentEpoch = bumpLocalEpoch(key)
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
  const backend = getBackend()
  if (backend) enqueueBucketOp(cwd, key, sentEpoch, () => backend.unmark(cwd, source, path))
}

export function markAllReviewItemsSeen(
  cwd: string,
  source: ReviewSource,
  entries: ReadonlyArray<{ path: string; fingerprint: ReviewSeenRecord }>
): void {
  if (entries.length === 0) return
  const key = bucketKey(cwd, source)
  const sentEpoch = bumpLocalEpoch(key)
  bucketUpdatedAt.set(key, nextTimestamp())
  const nextBuckets = new Map(latestBuckets)
  const nextMap = new Map(latestBuckets.get(key) ?? [])
  for (const entry of entries) {
    nextMap.delete(entry.path)
    nextMap.set(entry.path, entry.fingerprint)
  }
  nextBuckets.set(key, capReviewSeenEntries(nextMap))
  pruneReviewSeenBuckets(nextBuckets, bucketUpdatedAt)
  commitBuckets(nextBuckets)
  const backend = getBackend()
  if (backend) {
    const payload = entries.slice(-REVIEW_SEEN_MAX_PATHS_PER_BUCKET).map((e) => ({
      path: e.path,
      baseSig: e.fingerprint.baseSig,
      diffHash: e.fingerprint.diffHash,
    }))
    enqueueBucketOp(cwd, key, sentEpoch, () => backend.mark(cwd, source, payload))
  }
}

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

export function resetReviewSeenStore(): void {
  bucketUpdatedAt.clear()
  bucketEpoch.clear()
  localMutationEpoch.clear()
  bucketQueue.clear()
  syncedCwds.clear()
  commitBuckets(new Map())
}
