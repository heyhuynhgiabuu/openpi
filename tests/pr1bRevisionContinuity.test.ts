import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyReviewSeenSnapshot,
  attachReviewSeenBackend,
  backfillReviewDiffHash,
  getReviewSeenMap,
  resetReviewSeenStore,
  syncReviewSeenForCwd,
} from '../src/lib/reviewSeenState'
import { DaemonRpcError } from '../src/lib/daemon/daemonClient'
import { rememberSkippedBackfill } from '../src/lib/reviewSeenStorage'
import {
  createReviewSeenStore,
  type ReviewSeenBucketSnapshot as StoreSnapshot,
} from '../server/services/reviewSeenStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'

const toClient = (snap: StoreSnapshot) => ({ ...snap, entries: [...snap.entries] })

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

describe('PR 1b revision continuity and storage helpers', () => {
  it('keeps revision monotonic across clear(), last-row unmark(), and DB restart', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1b-rev-')))
    tempDirs.push(root)
    const dbPath = path.join(root, 'coca.sqlite')
    activeDb = await openUnifiedDatabase(dbPath)
    let store = createReviewSeenStore(activeDb.db)

    const marked = await store.mark('/repo', 'git', [
      { path: 'a.ts', baseSig: 's1', diffHash: 'h1' },
    ])
    applyReviewSeenSnapshot(toClient(marked))
    flush()
    expect(getReviewSeenMap('/repo', 'git').size).toBe(1)
    const [cleared] = await store.clear('/repo', 'git')
    expect(cleared).toBeDefined()
    expect(cleared?.revision).toBeGreaterThan(marked.revision)

    await activeDb.close()
    activeDb = await openUnifiedDatabase(dbPath)
    store = createReviewSeenStore(activeDb.db)
    const [afterClearRestart] = await store.list('/repo', 'git')
    expect(afterClearRestart).toBeDefined()
    if (afterClearRestart) {
      expect(afterClearRestart.entries).toEqual([])
      expect(afterClearRestart.revision).toBeGreaterThanOrEqual(cleared?.revision ?? 0)
      applyReviewSeenSnapshot(toClient(afterClearRestart))
      flush()
    }
    expect(getReviewSeenMap('/repo', 'git').size).toBe(0)

    const markedAgain = await store.mark('/repo', 'git', [
      { path: 'b.ts', baseSig: 's2', diffHash: 'h2' },
    ])
    applyReviewSeenSnapshot(toClient(markedAgain))
    flush()
    expect(getReviewSeenMap('/repo', 'git').size).toBe(1)
    flush()
    const unmarked = await store.unmark('/repo', 'git', 'b.ts')
    expect(unmarked.entries).toEqual([])
    expect(unmarked.revision).toBeGreaterThan(markedAgain.revision)

    await activeDb.close()
    activeDb = await openUnifiedDatabase(dbPath)
    store = createReviewSeenStore(activeDb.db)
    const [afterUnmarkRestart] = await store.list('/repo', 'git')
    expect(afterUnmarkRestart).toBeDefined()
    if (afterUnmarkRestart) {
      expect(afterUnmarkRestart.entries).toEqual([])
      expect(afterUnmarkRestart.revision).toBeGreaterThanOrEqual(unmarked.revision)
      applyReviewSeenSnapshot(toClient(afterUnmarkRestart))
      flush()
    }
    expect(getReviewSeenMap('/repo', 'git').size).toBe(0)
  })

  it('serializes concurrent list() and mark() calls without revision skew', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1b-tx-')))
    tempDirs.push(root)
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const store = createReviewSeenStore(activeDb.db)

    const [initial] = await store.list('/repo', 'git')
    const baseRev = initial?.revision ?? 0
    const [m1, l1, m2, l2] = await Promise.all([
      store.mark('/repo', 'git', [{ path: 'p1.ts', baseSig: 's1', diffHash: null }]),
      store.list('/repo', 'git'),
      store.mark('/repo', 'git', [{ path: 'p2.ts', baseSig: 's2', diffHash: null }]),
      store.list('/repo', 'git'),
    ])
    for (const [snap] of [l1, l2]) {
      expect(snap).toBeDefined()
      if (!snap) continue
      const paths = snap.entries.map((e) => e.path)
      if (paths.length === 0) {
        expect(snap.revision).toBeGreaterThanOrEqual(baseRev)
      } else if (paths.length === 1) {
        expect(snap.revision).toBe(paths[0] === 'p1.ts' ? m1.revision : m2.revision)
      } else {
        expect(snap.revision).toBe(Math.max(m1.revision, m2.revision))
      }
    }
  })

  it('does not evict oldest skipped backfill entry on duplicate key at cap', () => {
    const set = new Set<string>(['k1', 'k2'])
    rememberSkippedBackfill(set, 'k2', 2)
    expect([...set]).toEqual(['k1', 'k2'])
    rememberSkippedBackfill(set, 'k3', 2)
    expect([...set]).toEqual(['k2', 'k3'])
  })

  it('retries transient backfill failures on reopen and reconnect while keeping 403 denials skipped', async () => {
    let transientCalls = 0
    let deniedCalls = 0
    const resyncCbs = new Set<() => void>()
    const detach = attachReviewSeenBackend(
      {
        list: async () => [
          {
            cwd: '/repo',
            source: 'git',
            entries: [
              { path: 't.ts', baseSig: 's1', diffHash: null },
              { path: 'd.ts', baseSig: 's1', diffHash: null },
            ],
            revision: 10,
          },
        ],
        mark: async (cwd, source, entries) => {
          const p = entries[0]?.path
          if (p === 'd.ts') {
            deniedCalls += 1
            throw new DaemonRpcError(403, 'insufficient_role')
          }
          transientCalls += 1
          if (transientCalls <= 2) throw new Error('network timeout')
          return { cwd, source, entries: [...entries], revision: 11 }
        },
        unmark: async (cwd, source) => ({ cwd, source, entries: [], revision: 12 }),
        clear: async () => undefined,
        onChanged: () => () => undefined,
      },
      (cb) => {
        resyncCbs.add(cb)
        return () => {
          resyncCbs.delete(cb)
        }
      }
    )
    applyReviewSeenSnapshot({
      cwd: '/repo',
      source: 'git',
      entries: [
        { path: 't.ts', baseSig: 's1', diffHash: null },
        { path: 'd.ts', baseSig: 's1', diffHash: null },
      ],
      revision: 10,
    })
    flush()
    backfillReviewDiffHash('/repo', 'git', 't.ts', { baseSig: 's1', diffHash: 'h1' })
    backfillReviewDiffHash('/repo', 'git', 'd.ts', { baseSig: 's1', diffHash: 'h2' })
    await vi.waitFor(() => expect(deniedCalls).toBe(1))
    await vi.waitFor(() => expect(transientCalls).toBe(1))
    // Before reopen or reconnect, both stay suppressed (healing list uses clearTransient=false).
    await new Promise((r) => setTimeout(r, 15))
    backfillReviewDiffHash('/repo', 'git', 't.ts', { baseSig: 's1', diffHash: 'h1' })
    backfillReviewDiffHash('/repo', 'git', 'd.ts', { baseSig: 's1', diffHash: 'h2' })
    await new Promise((r) => setTimeout(r, 15))
    expect(transientCalls).toBe(1)
    expect(deniedCalls).toBe(1)
    // Workspace reopen clears transient skip for /repo; 403 remains skipped.
    await syncReviewSeenForCwd('/repo')
    backfillReviewDiffHash('/repo', 'git', 't.ts', { baseSig: 's1', diffHash: 'h1' })
    backfillReviewDiffHash('/repo', 'git', 'd.ts', { baseSig: 's1', diffHash: 'h2' })
    await vi.waitFor(() => expect(transientCalls).toBe(2))
    await new Promise((r) => setTimeout(r, 15))
    expect(deniedCalls).toBe(1)
    // SSE reconnect clears transient skip again and succeeds; 403 still remains skipped.
    for (const cb of resyncCbs) cb()
    await new Promise((r) => setTimeout(r, 15))
    backfillReviewDiffHash('/repo', 'git', 't.ts', { baseSig: 's1', diffHash: 'h1' })
    backfillReviewDiffHash('/repo', 'git', 'd.ts', { baseSig: 's1', diffHash: 'h2' })
    await vi.waitFor(() => expect(transientCalls).toBe(3))
    await new Promise((r) => setTimeout(r, 15))
    expect(deniedCalls).toBe(1)
    detach()
  })
})
