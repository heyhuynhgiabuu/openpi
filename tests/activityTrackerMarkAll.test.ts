import { describe, expect, it } from 'vitest'
import { createActivityTracker, type SubscribeFn } from '../electron/session/activityTracker'
import type { ActivityEntry, ActivityEvent } from '../electron/session/sessionActivity'

function makeWorld() {
  const world = {
    listeners: new Map<number, Set<(event: ActivityEvent) => void>>(),
    // SAFETY: literal has no inferred element type; entries are pushed with ActivityEntry shape.
    updates: [] as ActivityEntry[],
  }
  let now = 0
  const subscribe: SubscribeFn = async (id, onEvent) => {
    let set = world.listeners.get(id)
    if (!set) {
      set = new Set()
      world.listeners.set(id, set)
    }
    set.add(onEvent)
    return async () => {
      set.delete(onEvent)
    }
  }
  const tracker = createActivityTracker({
    subscribe,
    resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `Session ${id}` }),
    onUpdate: (entry) => world.updates.push(entry),
    notify: () => undefined,
    now: () => ++now,
  })
  const emit = (id: number, event: ActivityEvent) => {
    for (const cb of world.listeners.get(id) ?? []) cb(event)
  }
  return { world, tracker, emit }
}

describe('activityTracker.markAllViewed', () => {
  it('settles unreviewed and error entries to idle and pushes each change', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2, 3])
    emit(1, { type: 'agent_settled' }) // → unreviewed (not active)
    emit(2, { type: 'extension_error', error: 'boom' }) // → error
    world.updates.length = 0

    tracker.markAllViewed()

    const snap = tracker.snapshot()
    expect(snap.find((e) => e.conversationId === 1)?.status).toBe('idle')
    expect(snap.find((e) => e.conversationId === 2)?.status).toBe('idle')
    expect(world.updates.map((u) => u.conversationId).sort()).toEqual([1, 2])
    expect(world.updates.every((u) => u.status === 'idle')).toBe(true)
  })

  it('leaves running / needs_input / compacting untouched and is a no-op when empty', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2, 3])
    emit(1, { type: 'agent_start' }) // running
    emit(2, { type: 'ui_prompt_start', title: 'q' }) // needs_input
    emit(3, { type: 'compaction_start' }) // compacting
    world.updates.length = 0

    tracker.markAllViewed()

    const snap = tracker.snapshot()
    expect(snap.find((e) => e.conversationId === 1)?.status).toBe('running')
    expect(snap.find((e) => e.conversationId === 2)?.status).toBe('needs_input')
    expect(snap.find((e) => e.conversationId === 3)?.status).toBe('compacting')
    expect(world.updates).toEqual([])
  })
})
