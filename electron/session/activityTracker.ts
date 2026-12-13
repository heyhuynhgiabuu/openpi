/**
 * activityTracker.ts — main-process owner of per-conversation activity state
 * for the Agent inbox. Subscribes to the event stream of every conversation
 * it is asked to track (durableActivity bounds that to conversations the user
 * opened this run), reduces events via the pure reducer, marks the active
 * conversation viewed, and requests OS notifications on background
 * transitions into needs_input / error / unreviewed.
 */
import { createCaptureQueue } from './captureQueue'
import {
  notificationKindForTransition,
  notificationSnippet,
  snippetFromAgentEndMessages,
  type NotificationCapture,
} from './notificationCapture'
import { truncate } from './sessionEntryUtils'
import {
  isNotableStatus,
  reduceActivity,
  type ActivityEntry,
  type ActivityEvent,
} from './sessionActivity'

export type StopFn = () => Promise<void>
export type SubscribeFn = (
  conversationId: number,
  onEvent: (event: ActivityEvent) => void
) => Promise<StopFn>

export interface ActivityTrackerDeps {
  subscribe: SubscribeFn
  /** conversationId → {sessionPath, title, workspacePath} (session index row); re-read on every emit so a late first-prompt title replaces the placeholder. */
  resolveMeta: (conversationId: number) => {
    sessionPath: string
    title: string
    workspacePath?: string
  }
  /** Push a changed entry to the renderer. */
  onUpdate: (entry: ActivityEntry) => void
  /** Request an OS notification for a background transition. */
  notify: (entry: ActivityEntry) => void
  /** Persist one inbox row for a background transition; errors are contained by the tracker. */
  captureNotification?: (input: NotificationCapture) => Promise<void> | void
  /** Report a capture persistence failure without blocking activity updates. */
  onCaptureError?: (conversationId: number, error: unknown) => void
  now?: () => number
}

interface TrackedEntry {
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

export interface ActivityTracker {
  sync: (conversationIds: readonly number[]) => Promise<void>
  remove: (conversationId: number) => Promise<void>
  setActive: (conversationId: number | null) => void
  snapshot: () => ActivityEntry[]
  close: () => Promise<void>
}

const MAX_TEXT = 200

export function createActivityTracker(deps: ActivityTrackerDeps): ActivityTracker {
  const now = deps.now ?? (() => Date.now())
  const entries = new Map<number, TrackedEntry>()
  const stops = new Map<number, StopFn>()
  const captures = createCaptureQueue((id, error) => deps.onCaptureError?.(id, error))
  // id → shared subscribe promise: concurrent sync() calls (attach + snapshot
  // both trigger one) must not double-subscribe the same conversation.
  const inflight = new Map<number, Promise<void>>()
  // Latest sync()'s desired set — an in-flight track that resolves after a
  // newer sync consults this, not the stale entry map.
  let wanted = new Set<number>()
  // The conversation the user is currently viewing; trackInner stamps it so a
  // session attached BEFORE its first sync still counts as viewed.
  let activeId: number | null = null
  let closed = false
  let syncGen = 0
  let tick = 0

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

  const onEvent = (id: number, event: ActivityEvent) => {
    const tracked = entries.get(id)
    if (!tracked) return
    const prevStatus = tracked.entry.status
    const prevReason = tracked.entry.reason
    const at = now()
    if (event.type === 'agent_start' || event.type === 'auto_retry_start') {
      tracked.inRun = true
      delete tracked.runSnippet
    } else if (event.type === 'agent_end') {
      const snippet = snippetFromAgentEndMessages(event.messages)
      if (snippet) tracked.runSnippet = snippet
      else delete tracked.runSnippet
    } else if (event.type === 'compaction_start' && tracked.entry.status !== 'compacting') {
      tracked.beforeCompaction = { status: tracked.entry.status, reason: tracked.entry.reason }
    } else if (event.type === 'agent_settled') {
      tracked.inRun = false
      tracked.beforeCompaction = undefined
    }
    tracked.entry = reduceActivity(tracked.entry, event, at, tracked.active, tracked)
    const runSnippet = tracked.runSnippet
    if (event.type === 'agent_settled') delete tracked.runSnippet
    tracked.touched = ++tick
    if (tracked.entry.status === prevStatus && tracked.entry.reason === prevReason) return
    push(id)
    if (!tracked.active) {
      const entry = currentEntry(id)
      if (!entry) return
      const kind = notificationKindForTransition(
        event,
        { status: prevStatus, reason: prevReason },
        entry
      )
      if (kind && deps.captureNotification) {
        const input: NotificationCapture = {
          conversationId: id,
          sessionPath: entry.sessionPath,
          kind,
          title: entry.title,
          reason: entry.reason ?? null,
          snippet: notificationSnippet(kind, runSnippet, entry.reason),
          createdAt: new Date(at).toISOString(),
        }
        // Persistence is fire-and-forget for the event stream, but remove()
        // drains this queue before lifecycle cleanup can delete the rows.
        captures.add(id, () => deps.captureNotification?.(input))
      }
      if (isNotableStatus(entry.status)) deps.notify(entry)
    }
  }

  const untrack = async (id: number) => {
    // Renderer must hear the removal — push one last idle entry so the row
    // clears instead of lingering as a phantom unreviewed/error badge. Go
    // through currentEntry (fresh title, wire-length truncation) and drop the
    // stale reason — a >200-char reason would fail the preload schema.
    const pushed = currentEntry(id)
    entries.delete(id)
    const stop = stops.get(id)
    stops.delete(id)
    if (pushed) {
      const { reason: _dropped, ...rest } = pushed
      deps.onUpdate({ ...rest, status: 'idle' })
    }
    await stop?.().catch(() => undefined)
    // Entries are deleted before stop(), so no new capture can start; draining
    // here makes remove() a hard barrier for captures already in sqlite flight.
    await captures.drain(id)
  }

  const trackInner = async (id: number): Promise<void> => {
    if (closed || !wanted.has(id)) return
    const existing = entries.get(id)
    if (existing) {
      existing.touched = ++tick
      if (stops.has(id)) return
    } else {
      const meta = deps.resolveMeta(id)
      entries.set(id, {
        entry: { conversationId: id, ...meta, status: 'idle', since: now() },
        active: id === activeId,
        touched: ++tick,
        inRun: false,
      })
    }
    let stop: StopFn
    try {
      stop = await deps.subscribe(id, (event) => onEvent(id, event))
    } catch {
      entries.delete(id)
      return
    }
    if (closed || !wanted.has(id)) {
      // Subscribe resolved after close(), or while a newer desired-set change
      // (sync or explicit remove) had already dropped this conversation — the
      // late stop must fire or it leaks.
      await stop().catch(() => undefined)
      return
    }
    // An untrack-then-re-want while the subscribe was in flight leaves no
    // entry; recreate it so the re-track is not silently swallowed.
    if (!entries.has(id)) {
      const meta = deps.resolveMeta(id)
      entries.set(id, {
        entry: { conversationId: id, ...meta, status: 'idle', since: now() },
        active: id === activeId,
        touched: ++tick,
        inRun: false,
      })
    }
    stops.set(id, stop)
  }

  const track = (id: number): Promise<void> => {
    const running = inflight.get(id)
    if (running) return running
    const p = trackInner(id).finally(() => inflight.delete(id))
    inflight.set(id, p)
    return p
  }

  return {
    async sync(conversationIds) {
      const gen = ++syncGen
      wanted = new Set(conversationIds)
      for (const id of conversationIds) {
        await track(id)
      }
      // A newer sync() superseded this one's untracking pass — otherwise the
      // older (now stale) id list would untrack entries the newer sync added.
      if (gen !== syncGen) return
      // Untrack by entry, not just by stop: an in-flight subscribe whose stop
      // has not resolved yet must also be dropped (trackInner then stops it
      // the moment it lands).
      for (const id of [...entries.keys()]) {
        if (conversationIds.includes(id)) continue
        await untrack(id)
      }
    },
    async remove(conversationId) {
      wanted.delete(conversationId)
      await untrack(conversationId)
    },
    setActive(conversationId) {
      activeId = conversationId
      for (const [id, tracked] of entries) {
        if (id === conversationId) {
          tracked.active = true
          tracked.touched = ++tick
          // Viewed: a pending unreviewed/error settles into idle — the user
          // has now seen the conversation.
          if (tracked.entry.status === 'unreviewed' || tracked.entry.status === 'error') {
            tracked.entry = { ...tracked.entry, status: 'idle', since: now() }
            push(id)
          }
        } else if (tracked.active) {
          tracked.active = false
          // Leaving a conversation the user was viewing settles its pending
          // unreviewed/error — they saw it.
          if (tracked.entry.status === 'unreviewed' || tracked.entry.status === 'error') {
            tracked.entry = { ...tracked.entry, status: 'idle', since: now() }
            push(id)
          }
        }
      }
    },
    snapshot: () =>
      [...entries.keys()]
        .map((id) => currentEntry(id))
        .filter((entry): entry is ActivityEntry => entry !== null),
    async close() {
      closed = true
      const all = [...stops.values()]
      stops.clear()
      entries.clear()
      await Promise.all(all.map((stop) => stop().catch(() => undefined)))
    },
  }
}
