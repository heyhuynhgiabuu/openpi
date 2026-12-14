/**
 * consoleRing.ts — always-on ring of guest console errors and warnings for the
 * in-app Browser view. Errors feed the toolbar badge (`count()`); `snapshot()`
 * returns newest-first entries for the "attach to chat" flow. Entries survive
 * navigations and die with the view (the ring is rebuilt per controller).
 */
import type { WebContents, WebContentsConsoleMessageEventParams } from 'electron'
import type { BrowserConsoleEntry } from '../../../src/lib/ipc'

const MAX_ENTRIES = 50
const MAX_TEXT = 500
const MAX_LOCATION = 512

export interface ConsoleRing {
  attach(wc: WebContents): void
  /** Record one console-message detail (kept public for tests). */
  record(
    details: Pick<
      WebContentsConsoleMessageEventParams,
      'level' | 'message' | 'sourceId' | 'lineNumber'
    >
  ): void
  /** Number of error-level entries currently held. */
  count(): number
  /** Newest-first entries, capped at `limit`. */
  snapshot(limit?: number): BrowserConsoleEntry[]
  /** Drop everything (view closed — a reopened view starts empty). */
  clear(): void
}

export function createConsoleRing(opts?: { onChange?: () => void }): ConsoleRing {
  const entries: BrowserConsoleEntry[] = []
  const record: ConsoleRing['record'] = (details) => {
    if (details.level !== 'error' && details.level !== 'warning') return
    entries.push({
      level: details.level,
      text: details.message.slice(0, MAX_TEXT),
      location: `${details.sourceId}:${details.lineNumber}`.slice(0, MAX_LOCATION),
    })
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
    opts?.onChange?.()
  }
  return {
    attach(wc) {
      wc.on('console-message', (details) => record(details))
    },
    record,
    count: () => entries.reduce((n, e) => (e.level === 'error' ? n + 1 : n), 0),
    snapshot: (limit = 20) => entries.slice(-limit).reverse(),
    clear: () => {
      entries.length = 0
    },
  }
}
