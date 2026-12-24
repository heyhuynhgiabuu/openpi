import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildReviewSeenRpcMethods } from '../daemon/rpc/reviewSeenMethods'
import {
  createReviewSeenStore,
  type ReviewSeenBucketSnapshot as StoreSnapshot,
} from '../server/services/reviewSeenStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'
import {
  attachReviewSeenBackend,
  getReviewSeenMap,
  markAllReviewItemsSeen,
  markReviewPathSeen,
  resetReviewSeenStore,
  syncReviewSeenForCwd,
  unmarkReviewPathSeen,
} from '../src/lib/reviewSeenState'
import {
  REVIEW_SEEN_MAX_BUCKETS,
  REVIEW_SEEN_MAX_PATHS_PER_BUCKET,
  type ReviewSeenBucketSnapshot,
} from '../src/lib/reviewSeenStorage'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  vi.restoreAllMocks()
  resetReviewSeenStore()
  window.localStorage.clear()
  flush()
})

describe('reviewSeenState SQLite continuity and cross-device sync', () => {
  it('never reads or writes localStorage and keeps bounded in-memory LRU caps without a daemon', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem')
    const setSpy = vi.spyOn(Storage.prototype, 'setItem')
    for (let i = 0; i < REVIEW_SEEN_MAX_BUCKETS + 4; i += 1) {
      markReviewPathSeen(`/ws/repo-${i}`, 'git', 'README.md', {
        baseSig: `git:M:${i}:0:0`,
        diffHash: null,
      })
    }
    flush()
    expect(getReviewSeenMap('/ws/repo-0', 'git').size).toBe(0)
    expect(getReviewSeenMap(`/ws/repo-${REVIEW_SEEN_MAX_BUCKETS + 3}`, 'git').size).toBe(1)

    const many = Array.from({ length: REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 20 }, (_, idx) => ({
      path: `src/f-${idx}.ts`,
      fingerprint: { baseSig: `git:M:${idx}:0:0`, diffHash: null },
    }))
    markAllReviewItemsSeen('/ws/huge', 'git', many)
    flush()
    expect(getReviewSeenMap('/ws/huge', 'git').size).toBe(REVIEW_SEEN_MAX_PATHS_PER_BUCKET)
    expect(getReviewSeenMap('/ws/huge', 'git').has('src/f-0.ts')).toBe(false)
    expect(
      getReviewSeenMap('/ws/huge', 'git').has(`src/f-${REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 19}.ts`)
    ).toBe(true)
    expect(getSpy).not.toHaveBeenCalled()
    expect(setSpy).not.toHaveBeenCalled()
    expect(window.localStorage.length).toBe(0)
  })

  it('persists review_seen_state in SQLite across DB reopen with 32-bucket and 500-path LRU caps', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-rs-db-')))
    tempDirs.push(root)
    const dbPath = path.join(root, 'coca.sqlite')
    activeDb = await openUnifiedDatabase(dbPath)
    const store = createReviewSeenStore(activeDb.db)

    await store.mark('/ws/app', 'git', [
      { path: 'src/index.ts', baseSig: 'git:M:2:1:0', diffHash: 'abc' },
    ])
    for (let i = 0; i < REVIEW_SEEN_MAX_BUCKETS + 3; i += 1) {
      await store.mark(`/ws/lru-${i}`, 'git', [
        { path: 'README.md', baseSig: `git:M:${i}:0:0`, diffHash: null },
      ])
    }
    const many = Array.from({ length: REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 15 }, (_, idx) => ({
      path: `src/file-${idx}.ts`,
      baseSig: `git:M:${idx}:0:0`,
      diffHash: null,
    }))
    await store.mark('/ws/big', 'last-turn', many)

    await activeDb.close()
    activeDb = await openUnifiedDatabase(dbPath)
    const reopened = createReviewSeenStore(activeDb.db)

    // Oldest buckets (including /ws/app and /ws/lru-0..2) were evicted.
    expect((await reopened.list('/ws/app', 'git'))[0]?.entries).toEqual([])
    expect((await reopened.list('/ws/lru-0', 'git'))[0]?.entries).toEqual([])
    expect(
      (await reopened.list(`/ws/lru-${REVIEW_SEEN_MAX_BUCKETS + 2}`, 'git'))[0]?.entries
    ).toHaveLength(1)
    const big = (await reopened.list('/ws/big', 'last-turn'))[0]?.entries ?? []
    expect(big).toHaveLength(REVIEW_SEEN_MAX_PATHS_PER_BUCKET)
    expect(big.some((e) => e.path === 'src/file-0.ts')).toBe(false)
    expect(big.some((e) => e.path === `src/file-${REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 14}.ts`)).toBe(
      true
    )

    await reopened.unmark(
      '/ws/big',
      'last-turn',
      `src/file-${REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 14}.ts`
    )
    expect((await reopened.list('/ws/big', 'last-turn'))[0]?.entries).toHaveLength(
      REVIEW_SEEN_MAX_PATHS_PER_BUCKET - 1
    )
    await reopened.clear('/ws/big', 'last-turn')
    expect((await reopened.list('/ws/big', 'last-turn'))[0]?.entries).toEqual([])
  })

  it('syncs reviewSeen via RPC/SSE, blocks viewer mutations (403), and drops stale list responses', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-rs-rpc-')))
    const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-rs-ws-')))
    tempDirs.push(root, ws)
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const sessionIndex = await SessionIndexStore.open(activeDb.db)
    await sessionIndex.upsertWorkspace(ws)
    const store = createReviewSeenStore(activeDb.db)
    const broadcasts: StoreSnapshot[] = []
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildReviewSeenRpcMethods({
          dataDir: root,
          sessionIndex,
          db: activeDb.db,
          reviewSeenStore: store,
          onReviewSeenChanged: (snap) => broadcasts.push(snap),
        })
      ),
      isControlEnabled: () => true,
    })

    // Viewer can read but cannot mutate.
    expect(
      (await rpc.dispatch('reviewSeen.list', { cwd: ws }, { deviceId: 1, role: 'viewer' })).status
    ).toBe(200)
    expect(
      (
        await rpc.dispatch(
          'reviewSeen.mark',
          { cwd: ws, source: 'git', entries: [{ path: 'a.ts', baseSig: 's1', diffHash: null }] },
          { deviceId: 1, role: 'viewer' }
        )
      ).status
    ).toBe(403)

    // Owner mark broadcasts snapshot and persists.
    const markRes = await rpc.dispatch(
      'reviewSeen.mark',
      { cwd: ws, source: 'git', entries: [{ path: 'a.ts', baseSig: 's1', diffHash: 'h1' }] },
      { deviceId: 2, role: 'owner' }
    )
    expect(markRes.status).toBe(200)
    expect(broadcasts).toHaveLength(1)

    // Epoch guard: late list() response must NOT overwrite a newer local mark.
    let releaseList!: (v: ReviewSeenBucketSnapshot[]) => void
    const changedCbs = new Set<(snap: ReviewSeenBucketSnapshot) => void>()
    const detach = attachReviewSeenBackend({
      list: () =>
        new Promise((resolve) => {
          releaseList = resolve
        }),
      mark: async (cwd, source, entries) => ({ cwd, source, entries: [...entries] }),
      unmark: async (cwd, source) => ({ cwd, source, entries: [] }),
      clear: async () => undefined,
      onChanged: (cb) => {
        changedCbs.add(cb)
        return () => changedCbs.delete(cb)
      },
    })
    const pendingSync = syncReviewSeenForCwd(ws)
    markReviewPathSeen(ws, 'git', 'newer.ts', { baseSig: 's2', diffHash: 'h2' })
    releaseList([
      { cwd: ws, source: 'git', entries: [{ path: 'stale.ts', baseSig: 'old', diffHash: null }] },
    ])
    await pendingSync
    expect(getReviewSeenMap(ws, 'git').has('newer.ts')).toBe(true)
    expect(getReviewSeenMap(ws, 'git').has('stale.ts')).toBe(false)

    // Remote SSE push updates cache immediately.
    for (const cb of changedCbs) {
      cb({
        cwd: ws,
        source: 'git',
        entries: [{ path: 'from-mac.ts', baseSig: 's3', diffHash: 'h3' }],
      })
    }
    flush()
    expect(getReviewSeenMap(ws, 'git').has('from-mac.ts')).toBe(true)
    unmarkReviewPathSeen(ws, 'git', 'from-mac.ts')
    flush()
    expect(getReviewSeenMap(ws, 'git').size).toBe(0)
    detach()
  })
})
