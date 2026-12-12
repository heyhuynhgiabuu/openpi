import { describe, expect, it } from 'vitest'
import { createActivityTracker } from '../electron/session/activityTracker'
import type { ActivityEntry, ActivityEvent } from '../electron/session/sessionActivity'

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
