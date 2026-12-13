import { describe, expect, it, vi } from 'vitest'
import { createDurableActivity } from '../electron/session/durableActivity'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import type { NotificationCapture } from '../electron/session/notificationCapture'
import type { ActivityEntry, ActivityStatus } from '../electron/session/sessionActivity'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

vi.mock('../electron/services/notificationHost', () => ({
  showSystemNotification: vi.fn(),
}))

/**
 * #316: the extension UI gate reports prompt open/close per conversation through
 * DurableActivity.onPrompt — a background prompt must surface needs_input and one inbox
 * capture, an unopened-but-running conversation must be admitted first, and a prompt for a
 * conversation the harness no longer has open must produce nothing.
 */

function makeWorld(
  openIds: number[],
  options: {
    failFirstHarness?: boolean
    /** child conversationId → root conversationId, as the session index would report it. */
    roots?: Record<number, number>
    /** conversationIds the session index reports as archived or deleted. */
    archivedIds?: number[]
  } = {}
) {
  const listeners = new Map<number, Set<(event: Record<string, unknown>) => void>>()
  const pushed: ActivityEntry[] = []
  const captures: NotificationCapture[] = []
  const subscribed: number[] = []
  const logs: Array<['info' | 'warn' | 'error', string]> = []
  let harnessCalls = 0
  const harness = {
    listOpenConversationIds: () => [...openIds],
    subscribeEvents: async (id: number, cb: (e: Record<string, unknown>) => void) => {
      subscribed.push(id)
      let set = listeners.get(id)
      if (!set) listeners.set(id, (set = new Set()))
      set.add(cb)
      return async () => {
        set.delete(cb)
      }
    },
  }
  const durableId = (path: string) => Number(path.replace('durable://', ''))
  // SAFETY: durableActivity only reads getSessionTitle/getDurableWorkspacePath/
  // getDurableRootConversationId/isDurableSessionArchivedOrDeleted on the index
  // and subscribeEvents/listOpenConversationIds on the harness; other members would throw.
  const sessionIndex = {
    getSessionTitle: () => undefined,
    getDurableWorkspacePath: () => null,
    getDurableRootConversationId: (path: string) => options.roots?.[durableId(path)] ?? null,
    isDurableSessionArchivedOrDeleted: (path: string) =>
      options.archivedIds?.includes(durableId(path)) ?? false,
  } as unknown as SessionIndexStore
  // SAFETY: the fake covers only the harness surface durableActivity calls.
  const typedHarness = harness as unknown as MultiDurableHarness
  const activity = createDurableActivity({
    getHarness: async () => {
      harnessCalls += 1
      if (options.failFirstHarness && harnessCalls === 1) throw new Error('harness unavailable')
      return typedHarness
    },
    sessionIndex,
    onUpdate: (entry) => pushed.push(entry),
    captureNotification: (input) => {
      captures.push(input)
    },
    log: (level, text) => logs.push([level, text]),
  })
  const statusOf = (id: number): ActivityStatus | undefined =>
    activity.snapshot().find((e) => e.conversationId === id)?.status
  // onPrompt chains admission then reporting asynchronously; spin until the state lands.
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100; i += 1) {
      if (check()) return
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    throw new Error('condition never became true')
  }
  return {
    activity,
    pushed,
    captures,
    subscribed,
    logs,
    statusOf,
    until,
    resync: () => activity.resync(typedHarness),
  }
}

describe('durableActivity.onPrompt — needs_input wiring', () => {
  it('a background tracked conversation goes needs_input and captures one notification', async () => {
    const world = makeWorld([1])
    world.activity.setActive(1)
    world.activity.setActive(null)
    world.resync()
    await world.until(() => world.statusOf(1) !== undefined)
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(1) === 'needs_input')
    expect(world.captures).toHaveLength(1)
    expect(world.captures[0]?.kind).toBe('needs_input')
    expect(world.captures[0]?.reason).toBe('Confirm write on protected path')
  })

  it('the active conversation goes needs_input without a capture', async () => {
    const world = makeWorld([1])
    world.activity.setActive(1)
    world.resync()
    await world.until(() => world.statusOf(1) !== undefined)
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(1) === 'needs_input')
    expect(world.captures).toHaveLength(0)
  })

  it('an unopened but still-open conversation is admitted, then goes needs_input', async () => {
    const world = makeWorld([5])
    world.activity.onPrompt(5, 'start', 'Confirm edit on protected path')
    await world.until(() => world.statusOf(5) === 'needs_input')
    expect(world.captures[0]?.kind).toBe('needs_input')
  })

  it('a prompt for a conversation the harness does not have open yields no entry', async () => {
    const world = makeWorld([])
    world.activity.onPrompt(9, 'start', 'Confirm write on protected path')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(9)).toBeUndefined()
    expect(world.captures).toHaveLength(0)
  })

  it('an end for a never-admitted conversation is a plain no-op', async () => {
    // The end of a prompt whose conversation was archived while it hung must not
    // resurrect a ghost row: no admission, no subscription, no entry.
    const world = makeWorld([5])
    world.activity.onPrompt(5, 'end', 'Confirm write on protected path')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(5)).toBeUndefined()
    expect(world.subscribed).toEqual([])
  })

  it('a failed admission logs a warning, and a later start retries', async () => {
    const world = makeWorld([5], { failFirstHarness: true })
    world.activity.onPrompt(5, 'start', 'Confirm write on protected path')
    await world.until(() => world.logs.length > 0)
    expect(world.logs[0]?.[0]).toBe('warn')
    expect(world.logs[0]?.[1]).toContain('prompt start for 5 failed')
    expect(world.statusOf(5)).toBeUndefined()

    world.activity.onPrompt(5, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(5) === 'needs_input')
    expect(world.subscribed).toEqual([5])
  })

  it('a removed (archived/deleted) conversation is not re-admitted by a prompt start', async () => {
    // Archive/delete drops the row from tracking but leaves the run — and its
    // pending prompt — alive in the harness.
    const world = makeWorld([1])
    await world.activity.removeActivity(1)
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(1)).toBeUndefined()
    expect(world.subscribed).toEqual([])
    expect(world.captures).toHaveLength(0)
  })

  it('restoreActivity clears the removal mark, so prompts track again', async () => {
    const world = makeWorld([1])
    await world.activity.removeActivity(1)
    await world.activity.restoreActivity(1)
    await world.until(() => world.statusOf(1) !== undefined)
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(1) === 'needs_input')
    expect(world.captures[0]?.kind).toBe('needs_input')
  })

  it('a conversation the session index marks archived/deleted is skipped', async () => {
    const world = makeWorld([1], { archivedIds: [1] })
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(1)).toBeUndefined()
    expect(world.subscribed).toEqual([])
  })

  it('a subagent child prompt attributes needs_input to the root conversation', async () => {
    const world = makeWorld([1], { roots: { 7: 1 } })
    world.activity.setActive(1)
    world.activity.setActive(null)
    world.resync()
    await world.until(() => world.statusOf(1) !== undefined)
    world.activity.onPrompt(7, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(1) === 'needs_input')
    expect(world.statusOf(7)).toBeUndefined()
    expect(world.captures).toHaveLength(1)
    expect(world.captures[0]?.conversationId).toBe(1)

    world.activity.onPrompt(7, 'end', 'Confirm write on protected path')
    await world.until(() => world.statusOf(1) !== 'needs_input')
    expect(world.statusOf(7)).toBeUndefined()
  })

  it('overlapping parent and child prompts keep needs_input until the last one ends', async () => {
    const world = makeWorld([1], { roots: { 7: 1 } })
    world.activity.setActive(1)
    world.resync()
    await world.until(() => world.statusOf(1) !== undefined)
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    world.activity.onPrompt(7, 'start', 'Confirm edit on protected path')
    await world.until(() => world.statusOf(1) === 'needs_input')

    world.activity.onPrompt(1, 'end', 'Confirm write on protected path')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(1)).toBe('needs_input')

    world.activity.onPrompt(7, 'end', 'Confirm edit on protected path')
    await world.until(() => world.statusOf(1) !== 'needs_input')
  })

  it('a prompt with no resolvable conversation logs and produces no entry', async () => {
    const world = makeWorld([1])
    world.activity.onPrompt(9, 'start', 'Confirm write on protected path')
    await world.until(() => world.logs.length > 0)
    expect(world.logs[0]?.[0]).toBe('info')
    expect(world.statusOf(9)).toBeUndefined()
    expect(world.subscribed).toEqual([])
  })

  it('an end racing the start admission cannot leave needs_input stuck', async () => {
    const world = makeWorld([5])
    world.activity.onPrompt(5, 'start', 'Confirm write on protected path')
    world.activity.onPrompt(5, 'end', 'Confirm write on protected path')
    // Admission is async; the end must apply after it resolves, not be dropped into a
    // not-yet-tracked entry map.
    await world.until(() => world.statusOf(5) !== undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(5)).not.toBe('needs_input')
  })

  it('endRemoval hands authority back to the index: archived refuses, unarchived admits', async () => {
    // The removal mark guards only the mutation window. Once archive lands the index
    // says archived (refused); unarchive flips it back and prompts must flow again.
    const archivedIds = [1]
    const world = makeWorld([1], { archivedIds })
    await world.activity.removeActivity(1)
    world.activity.endRemoval(1)
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.statusOf(1)).toBeUndefined()
    expect(world.subscribed).toEqual([])

    archivedIds.length = 0 // markDurableSessionsArchived(paths, null) landed
    world.activity.onPrompt(1, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(1) === 'needs_input')
    expect(world.captures[0]?.kind).toBe('needs_input')
  })

  it('endRemoval releases a never-opened id after the mutation settles', async () => {
    // A failed mutation can strand the mark on cascade ids that were never tracked.
    const world = makeWorld([5])
    await world.activity.removeActivity(5)
    world.activity.endRemoval(5)
    world.activity.onPrompt(5, 'start', 'Confirm write on protected path')
    await world.until(() => world.statusOf(5) === 'needs_input')
    expect(world.captures[0]?.kind).toBe('needs_input')
  })
})
