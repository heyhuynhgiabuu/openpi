import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildReviewSeenRpcMethods } from '../daemon/rpc/reviewSeenMethods'
import { handleRpcHttpRequest } from '../server/remote/serverRpc'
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
      markReviewPathSeen(`/ws/repo-${i}`, 'git', 'README.md', { baseSig: `s:${i}`, diffHash: null })
    }
    flush()
    expect(getReviewSeenMap('/ws/repo-0', 'git').size).toBe(0)
    expect(getReviewSeenMap(`/ws/repo-${REVIEW_SEEN_MAX_BUCKETS + 3}`, 'git').size).toBe(1)
    const many = Array.from({ length: REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 20 }, (_, i) => ({
      path: `src/f-${i}.ts`,
      fingerprint: { baseSig: `s:${i}`, diffHash: null },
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
    const futureTs = Date.now() * 1_000 + 500_000_000
    await activeDb.db.run(
      'insert into review_seen_state (cwd, source, path, base_sig, diff_hash, updated_at) values (?, ?, ?, ?, ?, ?)',
      '/ws/future',
      'git',
      'old.ts',
      's0',
      null,
      futureTs
    )
    await activeDb.close()
    activeDb = await openUnifiedDatabase(dbPath)
    const afterSkew = createReviewSeenStore(activeDb.db)
    for (let i = 0; i < REVIEW_SEEN_MAX_BUCKETS + 1; i += 1) {
      await afterSkew.mark(`/ws/after-${i}`, 'git', [
        { path: 'new.ts', baseSig: 's1', diffHash: null },
      ])
    }
    expect((await afterSkew.list('/ws/future', 'git'))[0]?.entries).toEqual([])
    expect(
      (await afterSkew.list(`/ws/after-${REVIEW_SEEN_MAX_BUCKETS}`, 'git'))[0]?.entries
    ).toHaveLength(1)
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
      resolveDeviceRole: async (id) => (id === 1 ? 'viewer' : 'owner'),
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

    // Realistic 500-entry markAllSeen payload (>64 KiB) succeeds over HTTP.
    const largeEntries = Array.from({ length: REVIEW_SEEN_MAX_PATHS_PER_BUCKET }, (_, i) => ({
      path: `src/components/workbench/settings/providers/ExampleFile_${String(i).padStart(3, '0')}.tsx`,
      baseSig: 'git:Modified:123:45:0',
      diffHash: '1a2b3c4d',
    }))
    const rawBody = JSON.stringify({ cwd: ws, source: 'git', entries: largeEntries })
    expect(Buffer.byteLength(rawBody, 'utf8')).toBeGreaterThan(65_536)
    const req = Object.assign(new EventEmitter(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      destroy: vi.fn(),
    })
    let httpStatus = 0
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code: number) {
        httpStatus = code
        this.headersSent = true
      },
      end: vi.fn(),
    })
    const httpCall = handleRpcHttpRequest(
      rpc,
      'reviewSeen.mark',
      2,
      'owner',
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse
    )
    req.emit('data', Buffer.from(rawBody, 'utf8'))
    req.emit('end')
    await httpCall
    expect(httpStatus).toBe(200)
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
    let releaseUnmark!: (s: ReviewSeenBucketSnapshot) => void
    const echoCbs = new Set<(snap: ReviewSeenBucketSnapshot) => void>()
    const listSpy = vi.fn(async () => [
      {
        cwd: ws,
        source: 'git' as const,
        entries: [{ path: 'a.ts', baseSig: 's1', diffHash: null }],
      },
    ])
    const detach2 = attachReviewSeenBackend({
      list: listSpy,
      mark: vi.fn().mockRejectedValueOnce(new Error('network')),
      unmark: () => new Promise((r) => (releaseUnmark = r)),
      clear: async () => undefined,
      onChanged: (cb) => {
        echoCbs.add(cb)
        return () => echoCbs.delete(cb)
      },
    })
    markReviewPathSeen(ws, 'git', 'fail.ts', { baseSig: 's1', diffHash: null })
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1))
    flush()
    expect(getReviewSeenMap(ws, 'git').has('a.ts')).toBe(true)
    unmarkReviewPathSeen(ws, 'git', 'a.ts')
    await vi.waitFor(() => expect(releaseUnmark).toBeDefined())
    for (const cb of echoCbs) {
      cb({ cwd: ws, source: 'git', entries: [{ path: 'a.ts', baseSig: 's1', diffHash: null }] })
    }
    releaseUnmark({ cwd: ws, source: 'git', entries: [] })
    await vi.waitFor(() => {
      flush()
      expect(getReviewSeenMap(ws, 'git').size).toBe(0)
    })
    detach2()
  })
})
