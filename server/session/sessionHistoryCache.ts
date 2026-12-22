/**
 * sessionHistoryCache.ts — mtime-validated LRU-ish cache over JSONL history
 * pages. Extracted from SessionIndexStore so the store stays a wiring surface;
 * eviction is oldest-inserted-first, matching the previous inline behavior.
 */
import fs from 'node:fs'
import type { SessionHistoryPage } from '../../src/lib/ipc'
import {
  emptyHistoryPage,
  historyPageCacheKey,
  normalizeHistoryLimit,
  readSessionHistoryPage,
  type SessionHistoryPageOptions,
} from './sessionEntries'

export type MessageCache = Map<string, { mtime: number; page: SessionHistoryPage }>

export async function readCachedHistoryPage(
  cache: MessageCache,
  maxEntries: number,
  sessionPath: string,
  options: SessionHistoryPageOptions
): Promise<SessionHistoryPage> {
  try {
    const stat = fs.statSync(sessionPath)
    const cacheKey = historyPageCacheKey(
      sessionPath,
      normalizeHistoryLimit(options.limit),
      options.beforeEntryId,
      options.leafId
    )
    const cached = cache.get(cacheKey)
    if (cached && cached.mtime >= stat.mtimeMs) return cached.page

    if (cache.size >= maxEntries) {
      const firstKey = cache.keys().next().value
      if (firstKey !== undefined) cache.delete(firstKey)
    }

    const page = await readSessionHistoryPage(sessionPath, options)
    cache.set(cacheKey, { mtime: stat.mtimeMs, page })
    return page
  } catch {
    return emptyHistoryPage(options.limit ?? 50)
  }
}
