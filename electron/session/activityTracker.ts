/**
 * activityTracker.ts — main-process owner of per-conversation activity state
 * for the Agent inbox. Subscribes to every tracked conversation's event
 * stream (capped, soft), reduces events via the pure reducer, marks the
 * active conversation viewed, and requests OS notifications on background
 * transitions into needs_input / error / unreviewed.
 */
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
  /** conversationId → {sessionPath, title} (session index row); re-read on every emit so a late first-prompt title replaces the placeholder. */
  resolveMeta: (conversationId: number) => { sessionPath: string; title: string }
  /** Push a changed entry to the renderer. */
  onUpdate: (entry: ActivityEntry) => void
  /** Request an OS notification for a background transition. */
  notify: (entry: ActivityEntry) => void
  now?: () => number
  /** Soft cap on concurrent subscriptions (default 8) — only idle non-active entries are ever evicted; notable/live/active entries may exceed it. */
  cap?: number
}

interface TrackedEntry {
  entry: ActivityEntry
  active: boolean
  touched: number
}

export interface ActivityTracker {
  sync: (conversationIds: readonly number[]) => Promise<void>
  setActive: (conversationId: number | null) => void
  snapshot: () => ActivityEntry[]
  close: () => Promise<void>
}

export function createActivityTracker(deps: ActivityTrackerDeps): ActivityTracker {
  const now = deps.now ?? (() => Date.now())
  const cap = deps.cap ?? 8
  const entries = new Map<number, TrackedEntry>()
  const stops = new Map<number, StopFn>()
  // id → shared subscribe promise: concurrent sync() calls (attach + snapshot
  // both trigger one) must not double-subscribe the same conversation.
  const inflight = new Map<number, Promise<void>>()
  let closed = false
  let syncGen = 0
  let tick = 0

  /** Fresh title/sessionPath on every read so a renamed/first-prompt title shows. */
  const currentEntry = (id: number): ActivityEntry | null => {
    const tracked = entries.get(id)
    if (!tracked) return null
    const meta = deps.resolveMeta(id)
    if (meta.sessionPath !== tracked.entry.sessionPath || meta.title !== tracked.entry.title) {
      tracked.entry = { ...tracked.entry, sessionPath: meta.sessionPath, title: meta.title }
    }
    return { ...tracked.entry }
  }

  const push = (id: number) => {
    const entry = currentEntry(id)
    if (entry) deps.onUpdate(entry)
  }

  const onEvent = (id: number, event: ActivityEvent) => {
    const tracked = entries.get(id)
    if (!tracked) return
    const prev = tracked.entry.status
    tracked.entry = reduceActivity(tracked.entry, event, now(), tracked.active)
    tracked.touched = ++tick
    if (tracked.entry.status === prev) return
    push(id)
    if (!tracked.active && isNotableStatus(tracked.entry.status)) {
      const entry = currentEntry(id)
      if (entry) deps.notify(entry)
    }
  }

  const untrack = async (id: number) => {
    entries.delete(id)
    const stop = stops.get(id)
    stops.delete(id)
    await stop?.().catch(() => undefined)
  }

  /** Soft cap: only idle non-active entries may leave; notable/live/active stay subscribed past the cap. */
  const evictOverflow = async (newestId: number): Promise<void> => {
    const overflow = stops.size - cap
    if (overflow <= 0) return
    const evictable = [...entries.keys()]
      .filter(
        (key) =>
          key !== newestId && !entries.get(key)?.active && entries.get(key)?.entry.status === 'idle'
      )
      .sort((a, b) => (entries.get(a)?.touched ?? 0) - (entries.get(b)?.touched ?? 0))
    for (const key of evictable.slice(0, overflow)) {
      await untrack(key)
    }
  }

  const trackInner = async (id: number): Promise<void> => {
    if (closed) return
    const existing = entries.get(id)
    if (existing) {
      existing.touched = ++tick
      if (stops.has(id)) return
    } else {
      const meta = deps.resolveMeta(id)
      entries.set(id, {
        entry: { conversationId: id, ...meta, status: 'idle', since: now() },
        active: false,
        touched: ++tick,
      })
    }
    let stop: StopFn
    try {
      stop = await deps.subscribe(id, (event) => onEvent(id, event))
    } catch {
      entries.delete(id)
      return
    }
    // Subscribe resolved after close() or after an untrack removed the entry:
    // the late stop must fire immediately or the subscription leaks.
    if (closed || !entries.has(id)) {
      await stop().catch(() => undefined)
      return
    }
    stops.set(id, stop)
    await evictOverflow(id)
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
    setActive(conversationId) {
      for (const [id, tracked] of entries) {
        if (id === conversationId) {
          tracked.active = true
          tracked.touched = ++tick
          // Viewed: a pending unreviewed settles into idle.
          if (tracked.entry.status === 'unreviewed') {
            tracked.entry = { ...tracked.entry, status: 'idle', since: now() }
            push(id)
          }
        } else if (tracked.active) {
          tracked.active = false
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
