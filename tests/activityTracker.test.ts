import { describe, expect, it } from 'vitest'
import { createActivityTracker, type SubscribeFn } from '../electron/session/activityTracker'
import type { ActivityEntry, ActivityEvent } from '../electron/session/sessionActivity'

interface FakeWorld {
  listeners: Map<number, Set<(event: ActivityEvent) => void>>
  stopped: number[]
  updates: ActivityEntry[]
  notifications: ActivityEntry[]
}

function makeWorld(cap = 8) {
  const world: FakeWorld = {
    listeners: new Map(),
    stopped: [],
    updates: [],
    notifications: [],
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
      world.stopped.push(id)
    }
  }
  const tracker = createActivityTracker({
    subscribe,
    resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `Session ${id}` }),
    onUpdate: (entry) => world.updates.push(entry),
    notify: (entry) => world.notifications.push(entry),
    now: () => ++now,
    cap,
  })
  const emit = (id: number, event: ActivityEvent) => {
    for (const cb of world.listeners.get(id) ?? []) cb(event)
  }
  return { world, tracker, emit }
}

describe('activityTracker', () => {
  it('background settle → unreviewed + one notification; second settle does not re-notify', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    tracker.setActive(1)

    emit(2, { type: 'agent_start' })
    emit(2, { type: 'agent_settled' })
    const done = world.updates.at(-1)
    expect(done?.status).toBe('unreviewed')
    expect(done?.conversationId).toBe(2)
    expect(world.notifications).toHaveLength(1)
    expect(world.notifications[0]?.title).toBe('Session 2')

    emit(2, { type: 'agent_settled' })
    expect(world.notifications).toHaveLength(1)
  })

  it('active settle → idle, no notification', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1])
    tracker.setActive(1)
    emit(1, { type: 'agent_start' })
    emit(1, { type: 'agent_settled' })
    expect(world.updates.at(-1)?.status).toBe('idle')
    expect(world.notifications).toHaveLength(0)
  })

  it('needs_input and error in the background notify with their reason', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    tracker.setActive(1)
    emit(2, { type: 'ui_prompt_start', title: 'Allow rm?' })
    emit(2, { type: 'ui_prompt_end' })
    emit(2, { type: 'extension_error', error: 'faulted' })
    expect(world.notifications.map((n) => n.status)).toEqual(['needs_input', 'error'])
    expect(world.notifications[0]?.reason).toBe('Allow rm?')
    expect(world.notifications[1]?.reason).toBe('faulted')
  })

  it('activating a conversation marks a pending unreviewed as viewed (idle)', async () => {
    const { tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    tracker.setActive(1)
    emit(2, { type: 'agent_start' })
    emit(2, { type: 'agent_settled' })
    expect(tracker.snapshot().find((e) => e.conversationId === 2)?.status).toBe('unreviewed')

    tracker.setActive(2)
    const snap = tracker.snapshot()
    expect(snap.find((e) => e.conversationId === 2)?.status).toBe('idle')
    expect(snap.find((e) => e.conversationId === 1)?.status).toBe('idle')
  })

  it('a conversation removed from sync unsubscribes and leaves the snapshot', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    await tracker.sync([2])
    expect(world.stopped).toEqual([1])
    expect(tracker.snapshot().map((e) => e.conversationId)).toEqual([2])
    emit(1, { type: 'agent_start' })
    expect(world.updates.filter((u) => u.conversationId === 1)).toHaveLength(0)
  })

  it('caps subscriptions at the 8 most recently active, keeping the active one', async () => {
    const { world, tracker } = makeWorld(3)
    await tracker.sync([1])
    tracker.setActive(1)
    await tracker.sync([1, 2, 3, 4])
    expect(world.stopped).toEqual([2]) // oldest inactive evicted
    expect(world.listeners.has(1)).toBe(true)
    expect(
      tracker
        .snapshot()
        .map((e) => e.conversationId)
        .sort()
    ).toEqual([1, 3, 4])
  })

  it('close() unsubscribes everything', async () => {
    const { world, tracker } = makeWorld()
    await tracker.sync([1, 2])
    await tracker.close()
    expect(world.stopped.sort()).toEqual([1, 2])
    expect(tracker.snapshot()).toEqual([])
  })
})
