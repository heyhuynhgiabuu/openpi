import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  flushReviewSeenPersistence,
  getReviewSeenMap,
  hydrateReviewSeenFromStorage,
  markAllReviewItemsSeen,
  markReviewPathSeen,
  resetReviewSeenStore,
  unmarkReviewPathSeen,
} from '../src/lib/reviewSeenState'
import {
  REVIEW_SEEN_MAX_BUCKETS,
  REVIEW_SEEN_MAX_PATHS_PER_BUCKET,
  REVIEW_SEEN_STORAGE_KEY,
  savePersistedReviewSeen,
} from '../src/lib/reviewSeenStorage'

afterEach(() => {
  vi.restoreAllMocks()
  resetReviewSeenStore()
  flush()
})

describe('reviewSeenState bounded localStorage persistence', () => {
  it('persists seen records across simulated reload and clears cleanly on reset', () => {
    markReviewPathSeen('/ws/app', 'git', 'src/index.ts', {
      baseSig: 'git:M:2:1:0',
      diffHash: 'abc',
    })
    flushReviewSeenPersistence()

    const saved = window.localStorage.getItem(REVIEW_SEEN_STORAGE_KEY)
    expect(saved).toBeTruthy()

    // Simulate reload: drop in-memory map by hydrating from persisted storage.
    hydrateReviewSeenFromStorage()
    flush()
    expect(getReviewSeenMap('/ws/app', 'git').get('src/index.ts')).toEqual({
      baseSig: 'git:M:2:1:0',
      diffHash: 'abc',
    })

    // Unmarking the sole entry removes the persisted key cleanly.
    unmarkReviewPathSeen('/ws/app', 'git', 'src/index.ts')
    flushReviewSeenPersistence()
    expect(window.localStorage.getItem(REVIEW_SEEN_STORAGE_KEY)).toBeNull()

    // Reset clears both memory and storage.
    markReviewPathSeen('/ws/app', 'git', 'src/a.ts', { baseSig: 'git:A:1:0:0', diffHash: null })
    flushReviewSeenPersistence()
    resetReviewSeenStore()
    flush()
    expect(getReviewSeenMap('/ws/app', 'git').size).toBe(0)
    expect(window.localStorage.getItem(REVIEW_SEEN_STORAGE_KEY)).toBeNull()
  })

  it('hydrates safely to empty on malformed JSON or invalid schema in localStorage', () => {
    window.localStorage.setItem(REVIEW_SEEN_STORAGE_KEY, '{not valid json')
    hydrateReviewSeenFromStorage()
    expect(getReviewSeenMap('/ws/app', 'git').size).toBe(0)

    window.localStorage.setItem(
      REVIEW_SEEN_STORAGE_KEY,
      JSON.stringify({ version: 99, buckets: 'bad' })
    )
    hydrateReviewSeenFromStorage()
    expect(getReviewSeenMap('/ws/app', 'git').size).toBe(0)
  })

  it('enforces LRU bucket cap and per-bucket path cap', () => {
    for (let i = 0; i < REVIEW_SEEN_MAX_BUCKETS + 5; i += 1) {
      markReviewPathSeen(`/ws/repo-${i}`, 'git', 'README.md', {
        baseSig: `git:M:${i}:0:0`,
        diffHash: null,
      })
    }
    flushReviewSeenPersistence()
    hydrateReviewSeenFromStorage()
    flush()

    // Oldest 5 workspaces evicted; newest retained.
    expect(getReviewSeenMap('/ws/repo-0', 'git').size).toBe(0)
    expect(getReviewSeenMap('/ws/repo-4', 'git').size).toBe(0)
    expect(getReviewSeenMap(`/ws/repo-${REVIEW_SEEN_MAX_BUCKETS + 4}`, 'git').size).toBe(1)

    const manyEntries = Array.from({ length: REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 25 }, (_, idx) => ({
      path: `src/file-${idx}.ts`,
      fingerprint: { baseSig: `git:M:${idx}:0:0`, diffHash: null },
    }))
    markAllReviewItemsSeen('/ws/huge', 'git', manyEntries)
    flushReviewSeenPersistence()
    hydrateReviewSeenFromStorage()
    flush()
    const loaded = getReviewSeenMap('/ws/huge', 'git')
    expect(loaded.size).toBe(REVIEW_SEEN_MAX_PATHS_PER_BUCKET)
    expect(loaded.has('src/file-0.ts')).toBe(false)
    expect(loaded.has(`src/file-${REVIEW_SEEN_MAX_PATHS_PER_BUCKET + 24}.ts`)).toBe(true)
  })

  it('retries with fewer buckets on QuotaExceededError without throwing', () => {
    const buckets = new Map([
      ['/ws/1\0git', new Map([['a.ts', { baseSig: 's1', diffHash: null }]])],
      ['/ws/2\0git', new Map([['b.ts', { baseSig: 's2', diffHash: null }]])],
      ['/ws/3\0git', new Map([['c.ts', { baseSig: 's3', diffHash: null }]])],
      ['/ws/4\0git', new Map([['d.ts', { baseSig: 's4', diffHash: null }]])],
    ])
    const timestamps = new Map([
      ['/ws/1\0git', 100],
      ['/ws/2\0git', 200],
      ['/ws/3\0git', 300],
      ['/ws/4\0git', 400],
    ])
    let attempts = 0
    const origSetItem = window.localStorage.setItem.bind(window.localStorage)
    vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      attempts += 1
      if (attempts === 1) throw new DOMException('Quota exceeded', 'QuotaExceededError')
      origSetItem(key, value)
    })

    expect(() => savePersistedReviewSeen(buckets, timestamps)).not.toThrow()
    expect(attempts).toBe(2)

    hydrateReviewSeenFromStorage()
    flush()
    expect(getReviewSeenMap('/ws/4', 'git').has('d.ts')).toBe(true)
    expect(getReviewSeenMap('/ws/3', 'git').has('c.ts')).toBe(true)
    expect(getReviewSeenMap('/ws/1', 'git').has('a.ts')).toBe(false)
  })
})
