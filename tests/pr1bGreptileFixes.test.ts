import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRoot, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildReviewSeenRpcMethods } from '../daemon/rpc/reviewSeenMethods'
import { DaemonRpcError } from '../src/lib/daemon/daemonClient'
import { useReviewSeen } from '../src/hooks/useReviewSeen'
import {
  attachReviewSeenBackend,
  backfillReviewDiffHash,
  getReviewSeenMap,
  markReviewPathSeen,
  resetReviewSeenStore,
} from '../src/lib/reviewSeenState'
import {
  REVIEW_SEEN_MAX_BUCKETS,
  type ReviewSeenBucketSnapshot,
} from '../src/lib/reviewSeenStorage'
import {
  createReviewSeenStore,
  type ReviewSeenBucketSnapshot as StoreSnapshot,
} from '../server/services/reviewSeenStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  resetReviewSeenStore()
  flush()
})

describe('PR 1b Greptile fixes', () => {
  it('stops retrying denied backfillReviewDiffHash on viewer/control_disabled without looping', async () => {
    const mark = vi.fn(async () => {
      throw new DaemonRpcError(403, 'insufficient_role')
    })
    const list = vi.fn(async () => [
      {
        cwd: '/repo',
        source: 'git' as const,
        entries: [{ path: 'a.ts', baseSig: 'git:Modified:1:0:0', diffHash: null }],
        revision: 10,
      },
    ])
    const detach = attachReviewSeenBackend({
      list,
      mark,
      unmark: async (cwd, source) => ({ cwd, source, entries: [], revision: 11 }),
      clear: async () => undefined,
      onChanged: () => () => undefined,
    })
    const dispose = createRoot((d) => {
      useReviewSeen({
        cwd: () => '/repo',
        source: () => 'git',
        items: () => [
          {
            id: 'git:a.ts',
            path: 'a.ts',
            statusLabel: 'Modified',
            added: 1,
            removed: 0,
            kind: 'git',
            gitFile: { path: 'a.ts', status: 'M', staged: false, added: 1, removed: 0 },
          },
        ],
        gitDiffs: () => ({
          'a.ts': {
            status: 'loaded',
            diff: {
              path: 'a.ts',
              oldContent: 'a',
              newContent: 'b',
              rawPatch: '@@ -1 +1 @@\n-a\n+b',
              isNew: false,
              isDeleted: false,
              totalAdded: 1,
              totalRemoved: 0,
            },
          },
        }),
      })
      return d
    })
    await vi.waitFor(() => expect(mark).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(getReviewSeenMap('/repo', 'git').get('a.ts')?.diffHash).toBeNull()
    )
    // Further backfill invocations for the same (cwd, source, path, baseSig) must be skipped.
    backfillReviewDiffHash('/repo', 'git', 'a.ts', {
      baseSig: 'git:Modified:1:0:0',
      diffHash: 'deadbeef',
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(mark).toHaveBeenCalledTimes(1)
    dispose()
    detach()
  })

  it('bounds multi-file denied backfill to N marks and a single healing list resync', async () => {
    const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts']
    const mark = vi.fn(async () => {
      throw new DaemonRpcError(403, 'insufficient_role')
    })
    const list = vi.fn(async () => [
      {
        cwd: '/repo',
        source: 'git' as const,
        entries: names.map((p) => ({ path: p, baseSig: 'git:Modified:1:0:0', diffHash: null })),
        revision: 10,
      },
    ])
    const detach = attachReviewSeenBackend({
      list,
      mark,
      unmark: async (cwd, source) => ({ cwd, source, entries: [], revision: 11 }),
      clear: async () => undefined,
      onChanged: () => () => undefined,
    })
    const items = names.map((p) => ({
      id: `git:${p}`,
      path: p,
      statusLabel: 'Modified' as const,
      added: 1,
      removed: 0,
      kind: 'git' as const,
      gitFile: { path: p, status: 'M' as const, staged: false, added: 1, removed: 0 },
    }))
    const gitDiffs = Object.fromEntries(
      names.map((p) => [
        p,
        {
          status: 'loaded' as const,
          diff: {
            path: p,
            oldContent: 'old',
            newContent: `new-${p}`,
            rawPatch: `@@ -1 +1 @@\n-old\n+new-${p}`,
            isNew: false,
            isDeleted: false,
            totalAdded: 1,
            totalRemoved: 0,
          },
        },
      ])
    )
    const dispose = createRoot((d) => {
      useReviewSeen({
        cwd: () => '/repo',
        source: () => 'git',
        items: () => items,
        gitDiffs: () => gitDiffs,
      })
      return d
    })
    await vi.waitFor(() => expect(mark).toHaveBeenCalledTimes(names.length))
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => {
      const map = getReviewSeenMap('/repo', 'git')
      for (const p of names) expect(map.get(p)?.diffHash).toBeNull()
    })
    await new Promise((r) => setTimeout(r, 25))
    for (const p of names) {
      backfillReviewDiffHash('/repo', 'git', p, {
        baseSig: 'git:Modified:1:0:0',
        diffHash: 'deadbeef',
      })
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(mark).toHaveBeenCalledTimes(names.length)
    expect(list).toHaveBeenCalledTimes(2)
    dispose()
    detach()
  })

  it('orders cross-device replies by server revision so old HTTP replies cannot restore unmarked files', async () => {
    let releaseMark!: (s: ReviewSeenBucketSnapshot) => void
    const sseCbs = new Set<(snap: ReviewSeenBucketSnapshot) => void>()
    const detach = attachReviewSeenBackend({
      list: async () => [],
      mark: () => new Promise((r) => (releaseMark = r)),
      unmark: async (cwd, source) => ({ cwd, source, entries: [], revision: 102 }),
      clear: async () => undefined,
      onChanged: (cb) => {
        sseCbs.add(cb)
        return () => sseCbs.delete(cb)
      },
    })
    markReviewPathSeen('/repo', 'git', 'a.ts', { baseSig: 's1', diffHash: 'h1' })
    await vi.waitFor(() => expect(releaseMark).toBeDefined())
    for (const cb of sseCbs) {
      cb({
        cwd: '/repo',
        source: 'git',
        entries: [{ path: 'a.ts', baseSig: 's1', diffHash: 'h1' }],
        revision: 101,
      })
      cb({ cwd: '/repo', source: 'git', entries: [], revision: 102 })
    }
    flush()
    expect(getReviewSeenMap('/repo', 'git').size).toBe(0)
    // Delayed HTTP reply from our earlier mark (revision 101 < 102) MUST be ignored.
    releaseMark({
      cwd: '/repo',
      source: 'git',
      entries: [{ path: 'a.ts', baseSig: 's1', diffHash: 'h1' }],
      revision: 101,
    })
    await new Promise((r) => setTimeout(r, 20))
    flush()
    expect(getReviewSeenMap('/repo', 'git').size).toBe(0)
    detach()
  })

  it('broadcasts empty evicted bucket snapshots after commit when marks exceed 32 buckets', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1b-ev-')))
    const repos: string[] = []
    tempDirs.push(root)
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const sessionIndex = await SessionIndexStore.open(activeDb.db)
    for (let i = 0; i <= REVIEW_SEEN_MAX_BUCKETS; i += 1) {
      const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `coca-ev-${i}-`)))
      tempDirs.push(ws)
      repos.push(ws)
      await sessionIndex.upsertWorkspace(ws)
    }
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
      resolveDeviceRole: async () => 'owner',
    })
    for (const repo of repos) {
      const res = await rpc.dispatch(
        'reviewSeen.mark',
        { cwd: repo, source: 'git', entries: [{ path: 'a.ts', baseSig: 's1', diffHash: null }] },
        { deviceId: 1 }
      )
      expect(res.status).toBe(200)
    }
    const evicted = broadcasts.find((b) => b.cwd === repos[0] && b.entries.length === 0)
    expect(evicted).toBeDefined()
    expect(evicted?.revision).toBeGreaterThan(0)
    const last = broadcasts.at(-1)
    expect(last?.cwd).toBe(repos[REVIEW_SEEN_MAX_BUCKETS])
    expect(evicted?.revision).toBe(last?.revision)
  })
})
