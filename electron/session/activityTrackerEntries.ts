/**
 * activityTrackerEntries.ts — the entry-map half of the activity tracker:
 * the tracked-entry shape, the per-emit wire view (fresh title/sessionPath
 * re-read on every emit plus wire-length caps), the viewed-settle helper, and
 * the shared tick counter, extracted to keep activityTracker.ts under the
 * 300-LOC file budget.
 */
import { truncate } from './sessionEntryUtils'
import { settleViewed, type ActivityEntry } from './sessionActivity'

export interface TrackedEntry {
  entry: ActivityEntry
  active: boolean
  touched: number
  /** A run is in flight (agent_start/auto_retry_start → agent_settled). */
  inRun: boolean
  /** Last assistant snippet replayed on this run's agent_end, consumed by notification capture. */
  runSnippet?: string
  /** Status + reason before the current compaction, restored on compaction_end. */
  beforeCompaction?: { status: ActivityEntry['status']; reason?: string }
}

export interface TrackerEntryDeps {
  /** conversationId → {sessionPath, title, workspacePath} (session index row); re-read on every emit so a late first-prompt title replaces the placeholder. */
  resolveMeta: (conversationId: number) => {
    sessionPath: string
    title: string
    workspacePath?: string
  }
  /** Push a changed entry to the renderer. */
  onUpdate: (entry: ActivityEntry) => void
  now: () => number
}

const MAX_TEXT = 200

export function createTrackerEntryOps(deps: TrackerEntryDeps) {
  const entries = new Map<number, TrackedEntry>()
  let tick = 0
  const touch = (): number => ++tick

  /** Fresh title/sessionPath on every read + wire-length caps so a renamed/first-prompt title shows and nothing exceeds the IPC schema. */
  const currentEntry = (id: number): ActivityEntry | null => {
    const tracked = entries.get(id)
    if (!tracked) return null
    const meta = deps.resolveMeta(id)
    if (
      meta.sessionPath !== tracked.entry.sessionPath ||
      meta.title !== tracked.entry.title ||
      meta.workspacePath !== tracked.entry.workspacePath
    ) {
      const next: ActivityEntry = {
        ...tracked.entry,
        sessionPath: meta.sessionPath,
        title: meta.title,
      }
      if (meta.workspacePath !== undefined) next.workspacePath = meta.workspacePath
      else delete next.workspacePath
      tracked.entry = next
    }
    const out = { ...tracked.entry }
    out.title = truncate(out.title, MAX_TEXT)
    if (out.reason !== undefined) out.reason = truncate(out.reason, MAX_TEXT)
    return out
  }

  const push = (id: number) => {
    const entry = currentEntry(id)
    if (entry) deps.onUpdate(entry)
  }

  /** Viewed conversations settle pending unreviewed/error into idle. */
  const settleEntry = (id: number, tracked: TrackedEntry, at: number) => {
    const settled = settleViewed(tracked.entry, at)
    if (!settled) return
    tracked.entry = settled
    push(id)
  }

  const newTracked = (id: number, activeId: number | null): TrackedEntry => ({
    entry: { conversationId: id, ...deps.resolveMeta(id), status: 'idle', since: deps.now() },
    active: id === activeId,
    touched: touch(),
    inRun: false,
  })

  return { entries, touch, currentEntry, push, settleEntry, newTracked }
}
