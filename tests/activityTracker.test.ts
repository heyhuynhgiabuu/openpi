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

async function expectCaptureFailureLogged(
  captureNotification: () => Promise<void> | void,
  expectedMessage: string
): Promise<void> {
  const listeners = new Map<number, (event: ActivityEvent) => void>()
  const errors: Array<[number, unknown]> = []
  const tracker = createActivityTracker({
    subscribe: async (id, onEvent) => {
      listeners.set(id, onEvent)
      return async () => {
        listeners.delete(id)
      }
    },
    resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `Session ${id}` }),
    onUpdate: () => undefined,
    notify: () => undefined,
    captureNotification,
    onCaptureError: (id, error) => errors.push([id, error]),
  })
  await tracker.sync([1])
  listeners.get(1)?.({ type: 'agent_start' })
  listeners.get(1)?.({ type: 'agent_settled', aborted: false })
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(tracker.snapshot()[0]?.status).toBe('unreviewed')
  expect(errors).toHaveLength(1)
  expect(errors[0]?.[0]).toBe(1)
  const error = errors[0]?.[1]
  expect(error instanceof Error ? error.message : String(error)).toBe(expectedMessage)
  await tracker.close()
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

  it('logs an async capture failure without blocking the activity update', async () => {
    await expectCaptureFailureLogged(
      () => Promise.reject(new Error('sqlite insert failed')),
      'sqlite insert failed'
    )
  })

  it('logs a synchronous capture failure without blocking the activity update', async () => {
    await expectCaptureFailureLogged(() => {
      throw new Error('capture callback failed')
    }, 'capture callback failed')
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

  it('manual compaction on an idle session returns to idle; inside a run returns to running', async () => {
    const { tracker, emit } = makeWorld()
    await tracker.sync([1, 2])
    emit(1, { type: 'compaction_start' })
    expect(tracker.snapshot().find((e) => e.conversationId === 1)?.status).toBe('compacting')
    emit(1, { type: 'compaction_end' })
    expect(tracker.snapshot().find((e) => e.conversationId === 1)?.status).toBe('idle')

    emit(2, { type: 'agent_start' })
    emit(2, { type: 'compaction_start' })
    emit(2, { type: 'compaction_end' })
    expect(tracker.snapshot().find((e) => e.conversationId === 2)?.status).toBe('running')
    emit(2, { type: 'agent_settled' })
    expect(tracker.snapshot().find((e) => e.conversationId === 2)?.status).toBe('unreviewed')
  })

  it('compaction preserves the interrupted status and its reason', async () => {
    const { tracker, emit } = makeWorld()
    await tracker.sync([1])
    emit(1, { type: 'extension_error', error: 'boom' })
    emit(1, { type: 'compaction_start' })
    emit(1, { type: 'compaction_end' })
    const e = tracker.snapshot().find((s) => s.conversationId === 1)
    expect(e?.status).toBe('error')
    expect(e?.reason).toBe('boom')
  })

  it('a failed compaction maps to error with errorMessage', async () => {
    const { tracker, emit } = makeWorld()
    await tracker.sync([1])
    emit(1, { type: 'compaction_start' })
    emit(1, { type: 'compaction_end', errorMessage: 'context overflow' })
    const e = tracker.snapshot().find((s) => s.conversationId === 1)
    expect(e?.status).toBe('error')
    expect(e?.reason).toBe('context overflow')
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

  it('explicit removal during an in-flight subscribe stops the late subscription and leaves no ghost', async () => {
    const { world, tracker } = makeWorld()
    const syncing = tracker.sync([1])
    const removing = tracker.remove(1)

    await Promise.all([syncing, removing])

    expect(tracker.snapshot()).toEqual([])
    expect(world.stopped).toEqual([1])
    expect(world.listeners.get(1)?.size ?? 0).toBe(0)
    expect(world.updates.filter((u) => u.conversationId === 1).at(-1)?.status).toBe('idle')
  })

  it('close() unsubscribes everything', async () => {
    const { world, tracker } = makeWorld()
    await tracker.sync([1, 2])
    await tracker.close()
    expect(world.stopped.sort()).toEqual([1, 2])
    expect(tracker.snapshot()).toEqual([])
  })
})
