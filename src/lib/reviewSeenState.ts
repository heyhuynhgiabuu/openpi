import { createSignal } from 'solid-js'
import type { ReviewSource } from '../components/review/reviewCardHelpers'
import { DaemonRpcError } from './daemon/daemonClient'
import {
  buildBucketsFromSnapshot,
  classifyReviewItemSeen,
  clearSkippedBackfillsForCwd,
  clearSkippedBackfillsForPaths,
  computeReviewItemFingerprint,
  hashReviewText,
  recordSyncedCwd,
  rememberSkippedBackfill,
  removeBucketEntry,
  REVIEW_SEEN_MAX_PATHS_PER_BUCKET,
  upsertBucketEntries,
  type ReviewSeenAPI,
  type ReviewSeenBucketMap,
  type ReviewSeenBucketSnapshot,
  type ReviewSeenRecord,
} from './reviewSeenStorage'

export {
  classifyReviewItemSeen,
  computeReviewItemFingerprint,
  hashReviewText,
  type ReviewSeenRecord,
}
export type ReviewSeenStatus = 'new' | 'updated' | 'seen'

let latestBuckets = new Map<string, ReadonlyMap<string, ReviewSeenRecord>>()
const [seenBuckets, setSeenBuckets] = createSignal<ReviewSeenBucketMap>(latestBuckets)
const bucketUpdatedAt = new Map<string, number>()
const bucketEpoch = new Map<string, number>()
const localMutationEpoch = new Map<string, number>()
const bucketRevision = new Map<string, number>()
const bucketQueue = new Map<string, Promise<void>>()
const pendingBucketOps = new Map<string, number>()
const bucketResyncNeeded = new Map<string, boolean>()
const skippedBackfills = new Set<string>()
const transientSkippedBackfills = new Set<string>()
const inFlightBackfills = new Set<string>()
const syncedCwds = new Set<string>()
let storeGeneration = 0
let boundBackend: ReviewSeenAPI | null = null
let clockSeq = 0

function isPermissionDenial(error: unknown): boolean {
  return error instanceof DaemonRpcError && (error.status === 401 || error.status === 403)
}

function isBackfillSkipped(bfKey: string): boolean {
  return skippedBackfills.has(bfKey) || transientSkippedBackfills.has(bfKey)
}

function clearSkippedForPaths(key: string, paths: ReadonlyArray<string>): void {
  clearSkippedBackfillsForPaths(skippedBackfills, key, paths)
  clearSkippedBackfillsForPaths(transientSkippedBackfills, key, paths)
}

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
  if (snapshot.revision !== undefined) {
    const currentRev = bucketRevision.get(key) ?? -1
    if (snapshot.revision < currentRev) return
    bucketRevision.set(key, snapshot.revision)
  }
  bumpEpoch(key)
  commitBuckets(
    buildBucketsFromSnapshot(latestBuckets, key, snapshot.entries, bucketUpdatedAt, nextTimestamp())
  )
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
  run: () => Promise<ReviewSeenBucketSnapshot>,
  backfillKey?: string
): void {
  const gen = storeGeneration
  pendingBucketOps.set(key, (pendingBucketOps.get(key) ?? 0) + 1)
  const prev = bucketQueue.get(key) ?? Promise.resolve()
  const next = prev
    .then(async () => {
      if (gen !== storeGeneration) return
      if (backfillKey && isBackfillSkipped(backfillKey)) return
      const snapshot = await run()
      if (gen === storeGeneration && (localMutationEpoch.get(key) ?? 0) === sentLocalEpoch) {
        applyReviewSeenSnapshot(snapshot)
      }
    })
    .catch((error: unknown) => {
      if (gen !== storeGeneration) return
      if (backfillKey) {
        const target = isPermissionDenial(error) ? skippedBackfills : transientSkippedBackfills
        rememberSkippedBackfill(target, backfillKey)
      }
      bucketResyncNeeded.set(key, true)
    })
    .finally(() => {
      if (gen !== storeGeneration) return
      if (backfillKey) inFlightBackfills.delete(backfillKey)
      const remaining = (pendingBucketOps.get(key) ?? 1) - 1
      if (remaining <= 0) {
        pendingBucketOps.delete(key)
        if (bucketQueue.get(key) === next) bucketQueue.delete(key)
        const shouldResync = bucketResyncNeeded.delete(key)
        if (shouldResync) void syncReviewSeenForCwd(cwd, false)
      } else {
        pendingBucketOps.set(key, remaining)
      }
    })
  bucketQueue.set(key, next)
}

export async function syncReviewSeenForCwd(cwd: string, clearTransient = true): Promise<void> {
  if (!cwd) return
  const backend = getBackend()
  if (!backend) return
  if (clearTransient) clearSkippedBackfillsForCwd(transientSkippedBackfills, cwd)
  recordSyncedCwd(syncedCwds, cwd)
  const gitKey = bucketKey(cwd, 'git')
  const lastTurnKey = bucketKey(cwd, 'last-turn')
  const epochs = {
    git: bucketEpoch.get(gitKey) ?? 0,
    'last-turn': bucketEpoch.get(lastTurnKey) ?? 0,
  }
  const gen = storeGeneration
  try {
    const snapshots = await backend.list(cwd)
    if (gen !== storeGeneration) return
    for (const snap of snapshots) {
      const key = bucketKey(snap.cwd, snap.source)
      if ((bucketEpoch.get(key) ?? 0) === epochs[snap.source]) applyReviewSeenSnapshot(snap)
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
        for (const cwd of [...syncedCwds]) void syncReviewSeenForCwd(cwd, true)
      })
    : () => undefined
  return () => {
    stopChanged()
    stopResync()
    if (boundBackend === backend) boundBackend = null
  }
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
  fingerprint: ReviewSeenRecord,
  backfillKey?: string
): void {
  const key = bucketKey(cwd, source)
  if (!backfillKey) clearSkippedForPaths(key, [path])
  const sentEpoch = bumpLocalEpoch(key)
  commitBuckets(
    upsertBucketEntries(
      latestBuckets,
      key,
      [{ path, fingerprint }],
      bucketUpdatedAt,
      nextTimestamp()
    )
  )
  const backend = getBackend()
  if (backend) {
    if (backfillKey) inFlightBackfills.add(backfillKey)
    enqueueBucketOp(
      cwd,
      key,
      sentEpoch,
      () =>
        backend.mark(cwd, source, [
          { path, baseSig: fingerprint.baseSig, diffHash: fingerprint.diffHash },
        ]),
      backfillKey
    )
  }
}

export function unmarkReviewPathSeen(cwd: string, source: ReviewSource, path: string): void {
  const key = bucketKey(cwd, source)
  const nextBuckets = removeBucketEntry(latestBuckets, key, path, bucketUpdatedAt, nextTimestamp())
  if (!nextBuckets) return
  const sentEpoch = bumpLocalEpoch(key)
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
  clearSkippedForPaths(
    key,
    entries.map((entry) => entry.path)
  )
  const sentEpoch = bumpLocalEpoch(key)
  commitBuckets(upsertBucketEntries(latestBuckets, key, entries, bucketUpdatedAt, nextTimestamp()))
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
  const bfKey = `${key}\0${path}\0${fingerprint.baseSig}`
  if (isBackfillSkipped(bfKey) || inFlightBackfills.has(bfKey)) return
  markReviewPathSeen(cwd, source, path, fingerprint, bfKey)
}

export function resetReviewSeenStore(): void {
  storeGeneration += 1
  bucketUpdatedAt.clear()
  bucketEpoch.clear()
  localMutationEpoch.clear()
  bucketRevision.clear()
  bucketQueue.clear()
  pendingBucketOps.clear()
  bucketResyncNeeded.clear()
  skippedBackfills.clear()
  transientSkippedBackfills.clear()
  inFlightBackfills.clear()
  syncedCwds.clear()
  commitBuckets(new Map())
}
