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

describe('activityTracker — concurrency, close and eviction safety', () => {
  it('two concurrent sync() calls share one subscribe', async () => {
    const world = { calls: 0, listeners: new Map() }
    const subscribe = async (id: number, cb: (e: ActivityEvent) => void) => {
      world.calls += 1
      let set = world.listeners.get(id)
      if (!set) world.listeners.set(id, (set = new Set()))
      set.add(cb)
      await new Promise((r) => setTimeout(r, 5))
      return async () => set.delete(cb)
    }
    const tracker = createActivityTracker({
      subscribe,
      resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `S${id}` }),
      onUpdate: () => undefined,
      notify: () => undefined,
    })
    await Promise.all([tracker.sync([1]), tracker.sync([1])])
    expect(world.calls).toBe(1)
    await tracker.close()
  })

  it('close() during an in-flight subscribe stops the late subscription', async () => {
    const stopped: number[] = []
    let resolveSub: ((stop: () => Promise<void>) => void) | undefined
    const subscribe = () =>
      new Promise<() => Promise<void>>((resolve) => {
        resolveSub = resolve
      })
    const tracker = createActivityTracker({
      subscribe,
      resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `S${id}` }),
      onUpdate: () => undefined,
      notify: () => undefined,
    })
    const tracking = tracker.sync([7])
    await tracker.close()
    // The subscribe resolves only now — its stop must fire immediately.
    resolveSub?.(async () => {
      stopped.push(7)
    })
    await tracking
    expect(stopped).toEqual([7])
    expect(tracker.snapshot()).toEqual([])
  })

  it('untracked while subscribe is in-flight → late stop still fires', async () => {
    const stopped: number[] = []
    let resolveSub: ((stop: () => Promise<void>) => void) | undefined
    const subscribe = (id: number) => {
      if (id !== 5) return Promise.resolve(async () => undefined)
      return new Promise<() => Promise<void>>((resolve) => {
        resolveSub = resolve
      })
    }
    const tracker = createActivityTracker({
      subscribe,
      resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `S${id}` }),
      onUpdate: () => undefined,
      notify: () => undefined,
    })
    const tracking = tracker.sync([5])
    // sync([2]) drops conv 5 while its subscribe is still in flight.
    const resync = tracker.sync([2])
    resolveSub?.(async () => {
      stopped.push(5)
    })
    await Promise.all([tracking, resync])
    expect(stopped).toEqual([5])
    expect(tracker.snapshot().map((e) => e.conversationId)).toEqual([2])
    await tracker.close()
  })

  it('notable / running / active entries are never evicted — cap is soft', async () => {
    const { world, tracker, emit } = makeWorld(1)
    await tracker.sync([1])
    emit(1, { type: 'agent_start' }) // running — not evictable
    emit(1, { type: 'extension_error', error: 'boom' }) // error — notable
    await tracker.sync([1, 2])
    // cap=1 but conv 1 must not be dropped: both subscriptions live.
    expect(world.stopped).toEqual([])
    expect(
      tracker
        .snapshot()
        .map((e) => e.conversationId)
        .sort()
    ).toEqual([1, 2])
    await tracker.close()
  })

  it('idle entries are still evicted oldest-first within the cap', async () => {
    const { world, tracker } = makeWorld(2)
    await tracker.sync([1])
    tracker.setActive(1)
    await tracker.sync([1, 2, 3])
    expect(world.stopped).toEqual([2])
    expect(
      tracker
        .snapshot()
        .map((e) => e.conversationId)
        .sort()
    ).toEqual([1, 3])
    await tracker.close()
  })

  it('re-resolves the title on push and on snapshot (late first-prompt title)', async () => {
    const titles = new Map([[1, 'Session 1']])
    // SAFETY: test-fake update sink — entries are produced by the tracker itself.
    const world = {
      updates: [] as ActivityEntry[],
      listeners: new Map<number, Set<(e: ActivityEvent) => void>>(),
    }
    const subscribe = async (id: number, cb: (e: ActivityEvent) => void) => {
      let set = world.listeners.get(id)
      if (!set) world.listeners.set(id, (set = new Set()))
      set.add(cb)
      return async () => {
        set.delete(cb)
      }
    }
    const tracker = createActivityTracker({
      subscribe,
      resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: titles.get(id) ?? `S${id}` }),
      onUpdate: (entry) => world.updates.push(entry),
      notify: () => undefined,
    })
    await tracker.sync([1])
    expect(tracker.snapshot()[0]?.title).toBe('Session 1')
    titles.set(1, '')
    for (const cb of world.listeners.get(1) ?? []) cb({ type: 'agent_start' })
    expect(world.updates.at(-1)?.title).toBe('')
    expect(tracker.snapshot()[0]?.title).toBe('')
    await tracker.close()
  })
})
