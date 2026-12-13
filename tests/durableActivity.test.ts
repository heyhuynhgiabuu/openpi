import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDurableActivity } from '../electron/session/durableActivity'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

vi.mock('../electron/services/notificationHost', () => ({
  showSystemNotification: vi.fn(),
}))

function makeWorld(openIds: number[] = []) {
  const listeners = new Map<number, Set<(event: Record<string, unknown>) => void>>()
  const subscribed: number[] = []
  const stopped: number[] = []
  const harness = {
    listOpenConversationIds: () => [...openIds],
    subscribeEvents: async (id: number, cb: (e: Record<string, unknown>) => void) => {
      subscribed.push(id)
      let set = listeners.get(id)
      if (!set) listeners.set(id, (set = new Set()))
      set.add(cb)
      return async () => {
        set.delete(cb)
        stopped.push(id)
      }
    },
  }
  // SAFETY: the fake covers only the harness surface durableActivity calls;
  // anything else it would touch would throw TypeError, pinning the seam.
  const sessionIndex = {
    getSessionTitle: () => undefined,
    getDurableWorkspacePath: () => null,
    // SAFETY: same — durableActivity only reads getSessionTitle/getDurableWorkspacePath.
  } as unknown as SessionIndexStore
  // SAFETY: the fake covers only the harness surface durableActivity calls;
  // anything else it would touch would throw TypeError, pinning the seam.
  const typedHarness = harness as unknown as MultiDurableHarness
  const activity = createDurableActivity({
    getHarness: async () => typedHarness,
    sessionIndex,
  })
  const emit = (id: number, event: Record<string, unknown>) => {
    for (const cb of listeners.get(id) ?? []) cb(event)
  }
  return { activity, subscribed, stopped, emit, resync: () => activity.resync(typedHarness) }
}

const openN = (activity: ReturnType<typeof makeWorld>['activity'], ids: number[]) => {
  for (const id of ids) activity.setActive(id)
}

describe('durableActivity — bounded tracking', () => {
  let world: ReturnType<typeof makeWorld>
  beforeEach(() => {
    world = makeWorld([1, 2, 3, 100, 101, 102])
  })

  it('does not subscribe to harness-open conversations the user never opened', async () => {
    world.resync()
    await Promise.resolve()
    expect(world.subscribed).toEqual([])
  })

  it('opening a conversation adds it to the tracked set', async () => {
    world.activity.setActive(3)
    world.resync()
    await new Promise((r) => setTimeout(r, 0))
    expect(world.subscribed).toEqual([3])
  })

  it('past 16 idle + the active one, the oldest idle drops', async () => {
    const ids = Array.from({ length: 18 }, (_, i) => i + 1)
    world = makeWorld(ids)
    openN(world.activity, ids) // conv 18 ends up active
    world.resync()
    await new Promise((r) => setTimeout(r, 0))
    // conv 1 is never subscribed — the cap drops it from wanted up front.
    expect(world.stopped).toEqual([])
    expect(world.subscribed.sort((a, b) => a - b)).toEqual(ids.slice(1))
  })

  it('a notable entry is retained past the cap; the next-oldest idle drops', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => i + 1)
    world = makeWorld(ids)
    const resync = async () => {
      world.resync()
      await new Promise((r) => setTimeout(r, 0))
    }
    openN(world.activity, ids.slice(0, 18)) // active 18; idle 1..17
    await resync() // conv 1 outside the cap — never subscribed
    world.emit(2, { type: 'extension_error', error: 'boom' }) // conv 2 → error
    world.activity.setActive(19)
    await resync() // active 19; idle 18..3 = 16 kept; 2 error kept
    world.activity.setActive(20)
    await resync() // idle 19..3 = 17 → oldest idle 3 drops; error 2 stays
    expect(world.stopped).toEqual([3])
    expect(world.subscribed).toContain(20)
    expect(world.activity.snapshot().find((e) => e.conversationId === 2)?.status).toBe('error')
  })
})
