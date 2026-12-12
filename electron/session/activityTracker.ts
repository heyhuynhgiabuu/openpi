/**
 * activityTracker.ts — main-process owner of per-conversation activity state
 * for the Agent inbox. Subscribes to every tracked conversation's event
 * stream (capped), reduces events via the pure reducer, marks the active
 * conversation viewed, and requests OS notifications on background
 * transitions into needs_input / error / unreviewed.
 */
import {
  isNotableStatus,
  reduceActivity,
  type ActivityEntry,
  type ActivityEvent,
  type ActivityStatus,
} from './sessionActivity'

export type StopFn = () => Promise<void>
export type SubscribeFn = (
  conversationId: number,
  onEvent: (event: ActivityEvent) => void
) => Promise<StopFn>

export interface ActivityTrackerDeps {
  subscribe: SubscribeFn
  /** conversationId → {sessionPath, title} (session index row). */
  resolveMeta: (conversationId: number) => { sessionPath: string; title: string }
  /** Push a changed entry to the renderer. */
  onUpdate: (entry: ActivityEntry) => void
  /** Request an OS notification for a background transition. */
  notify: (entry: ActivityEntry) => void
  now?: () => number
  /** Max concurrent subscriptions (default 8). */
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
  let tick = 0

  const push = (id: number) => {
    const tracked = entries.get(id)
    if (tracked) deps.onUpdate({ ...tracked.entry })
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
      deps.notify({ ...tracked.entry })
    }
  }

  const track = async (id: number): Promise<void> => {
    if (stops.has(id)) {
      const existing = entries.get(id)
      if (existing) existing.touched = ++tick
      return
    }
    const meta = deps.resolveMeta(id)
    entries.set(id, {
      entry: { conversationId: id, ...meta, status: 'idle', since: now() },
      active: false,
      touched: ++tick,
    })
    try {
      stops.set(id, await deps.subscribe(id, (event) => onEvent(id, event)))
    } catch {
      entries.delete(id)
      return
    }
    // Evict least-recently-touched INACTIVE conversations beyond the cap.
    const overflow = stops.size - cap
    if (overflow <= 0) return
    const idle = [...entries.keys()]
      .filter((key) => key !== id && !entries.get(key)?.active)
      .sort((a, b) => (entries.get(a)?.touched ?? 0) - (entries.get(b)?.touched ?? 0))
    for (const key of idle.slice(0, overflow)) {
      entries.delete(key)
      const stop = stops.get(key)
      stops.delete(key)
      await stop?.().catch(() => undefined)
    }
  }

  return {
    async sync(conversationIds) {
      for (const id of conversationIds) {
        await track(id)
      }
      for (const [id, stop] of [...stops]) {
        if (conversationIds.includes(id)) continue
        stops.delete(id)
        entries.delete(id)
        await stop().catch(() => undefined)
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
    snapshot: () => [...entries.values()].map((tracked) => ({ ...tracked.entry })),
    async close() {
      const all = [...stops.values()]
      stops.clear()
      entries.clear()
      await Promise.all(all.map((stop) => stop().catch(() => undefined)))
    },
  }
}
