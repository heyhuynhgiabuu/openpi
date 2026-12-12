import { describe, expect, it } from 'vitest'
import { createActivityTracker, type SubscribeFn } from '../electron/session/activityTracker'
import type { ActivityEntry, ActivityEvent } from '../electron/session/sessionActivity'
import { activityEntrySchema } from '../src/lib/ipc'

interface FakeWorld {
  listeners: Map<number, Set<(event: ActivityEvent) => void>>
  stopped: number[]
  updates: ActivityEntry[]
  notifications: ActivityEntry[]
}

function makeWorld() {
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
  })
  const emit = (id: number, event: ActivityEvent) => {
    for (const cb of world.listeners.get(id) ?? []) cb(event)
  }
  return { world, tracker, emit }
}

/** Controllable in-flight subscribe for one id, synchronous for others. */
function makeControllableWorld(slowId: number) {
  const world = {
    stopped: [] as number[],
    listeners: new Map<number, Set<(e: ActivityEvent) => void>>(),
  }
  let releaseFn: (() => void) | undefined
  const subscribe = (id: number, cb: (e: ActivityEvent) => void) => {
    let set = world.listeners.get(id)
    if (!set) world.listeners.set(id, (set = new Set()))
    set.add(cb)
    const reg = Promise.resolve(async () => {
      set.delete(cb)
      world.stopped.push(id)
    })
    if (id !== slowId) return reg
    return new Promise<() => Promise<void>>((resolve) => {
      releaseFn = () => void reg.then(resolve)
    })
  }
  const tracker = createActivityTracker({
    subscribe,
    resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `S${id}` }),
    onUpdate: () => undefined,
    notify: () => undefined,
  })
  return {
    world,
    tracker,
    release: () => releaseFn?.(),
  }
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

  it('a session attached BEFORE its first sync is tracked as active — never unreviewed, never notifies', async () => {
    const { world, tracker, emit } = makeWorld()
    // attachActiveConversation calls setActive(id) before sync lands.
    tracker.setActive(1)
    await tracker.sync([1])
    emit(1, { type: 'agent_start' })
    emit(1, { type: 'agent_settled' })
    expect(tracker.snapshot()[0]?.status).toBe('idle')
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

  it('activating a conversation clears a pending error to idle', async () => {
    const { tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    tracker.setActive(1)
    emit(2, { type: 'extension_error', error: 'boom' })
    expect(tracker.snapshot().find((e) => e.conversationId === 2)?.status).toBe('error')
    tracker.setActive(2)
    expect(tracker.snapshot().find((e) => e.conversationId === 2)?.status).toBe('idle')
  })

  it('untrack pushes a truncated, reason-free idle entry that parses the wire schema', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1])
    emit(1, { type: 'extension_error', error: 'e'.repeat(500) })
    await tracker.sync([])
    const last = world.updates.filter((u) => u.conversationId === 1).at(-1)
    expect(last?.status).toBe('idle')
    expect(last?.reason).toBeUndefined()
    expect(() => activityEntrySchema.parse(last)).not.toThrow()
  })

  it('leaving the active conversation clears its pending error/unreviewed to idle', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    tracker.setActive(2)
    emit(2, { type: 'extension_error', error: 'seen while viewing' })
    expect(tracker.snapshot().find((e) => e.conversationId === 2)?.status).toBe('error')
    tracker.setActive(1)
    const snap = tracker.snapshot()
    expect(snap.find((e) => e.conversationId === 2)?.status).toBe('idle')
    const pushed = world.updates.filter((u) => u.conversationId === 2).at(-1)
    expect(pushed?.status).toBe('idle')
  })

  it('a conversation removed from sync unsubscribes, pushes a last idle entry and leaves the snapshot', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    emit(1, { type: 'agent_start' })
    emit(1, { type: 'agent_settled' })
    await tracker.sync([2])
    expect(world.stopped).toEqual([1])
    expect(tracker.snapshot().map((e) => e.conversationId)).toEqual([2])
    const removed = world.updates.filter((u) => u.conversationId === 1).at(-1)
    expect(removed?.status).toBe('idle')
    emit(1, { type: 'agent_start' })
    expect(world.updates.filter((u) => u.conversationId === 1)).toHaveLength(3)
  })

  it('subscribes to every open conversation (no cap)', async () => {
    const { world, tracker } = makeWorld()
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    await tracker.sync(ids)
    expect(world.stopped).toEqual([])
    expect(tracker.snapshot()).toHaveLength(10)
    for (const id of ids) expect(world.listeners.has(id)).toBe(true)
  })

  it('pushes an update when only the reason changes (same status)', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1])
    emit(1, { type: 'extension_error', error: 'first' })
    emit(1, { type: 'extension_error', error: 'second' })
    const errors = world.updates.filter((u) => u.conversationId === 1 && u.status === 'error')
    expect(errors.map((u) => u.reason)).toEqual(['first', 'second'])
  })

  it('truncates title and reason to 200 chars before pushing and in the snapshot', async () => {
    const { world, tracker, emit } = makeWorld()
    await tracker.sync([1])
    emit(1, { type: 'extension_error', error: 'e'.repeat(500) })
    expect(world.updates.at(-1)?.reason?.length).toBe(200)
    const snap = tracker.snapshot()[0]
    expect(snap?.reason?.length).toBe(200)
    expect(snap?.title?.length ?? 0).toBeLessThanOrEqual(200)
  })

  it('close() unsubscribes everything', async () => {
    const { world, tracker } = makeWorld()
    await tracker.sync([1, 2])
    await tracker.close()
    expect(world.stopped.sort()).toEqual([1, 2])
    expect(tracker.snapshot()).toEqual([])
  })
})

describe('activityTracker — concurrency, close and re-track', () => {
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
    const { world, tracker, release } = makeControllableWorld(7)
    const tracking = tracker.sync([7])
    await tracker.close()
    // The subscribe resolves only now — its stop must fire immediately.
    release()
    await tracking
    expect(world.stopped).toEqual([7])
    expect(tracker.snapshot()).toEqual([])
  })

  it('untracked while subscribe is in-flight → late stop still fires', async () => {
    const { world, tracker, release } = makeControllableWorld(5)
    const tracking = tracker.sync([5])
    // sync([2]) drops conv 5 while its subscribe is still in flight.
    const resync = tracker.sync([2])
    release()
    await Promise.all([tracking, resync])
    expect(world.stopped).toEqual([5])
    expect(tracker.snapshot().map((e) => e.conversationId)).toEqual([2])
    await tracker.close()
  })

  it('sync([1]) → sync([]) → sync([1]) while the subscribe is in-flight → conv 1 ends up tracked', async () => {
    const { world, tracker, release } = makeControllableWorld(1)
    const t1 = tracker.sync([1])
    const t2 = tracker.sync([])
    const t3 = tracker.sync([1])
    release()
    await Promise.all([t1, t2, t3])
    expect(world.stopped.filter((id) => id === 1)).toEqual([])
    expect(world.listeners.get(1)?.size).toBe(1)
    expect(tracker.snapshot().map((e) => e.conversationId)).toEqual([1])
    await tracker.close()
  })

  it('re-resolves the title on push and on snapshot (late first-prompt title)', async () => {
    const titles = new Map([[1, 'Session 1']])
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
    titles.set(1, 'fix the flaky test')
    for (const cb of world.listeners.get(1) ?? []) cb({ type: 'agent_start' })
    expect(world.updates.at(-1)?.title).toBe('fix the flaky test')
    expect(tracker.snapshot()[0]?.title).toBe('fix the flaky test')
    await tracker.close()
  })
})
