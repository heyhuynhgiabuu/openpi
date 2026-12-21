import { beforeEach, describe, expect, it } from 'vitest'
import { createDurableActivity } from '../electron/session/durableActivity'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import type { NotificationCapture } from '../electron/session/notificationCapture'
import type { ActivityEntry } from '../electron/session/sessionActivity'

function makeWorld(
  openIds: number[] = [],
  workspacePath: string | null = null,
  options: {
    captures?: NotificationCapture[]
    captureNotification?: (input: NotificationCapture) => Promise<void> | void
    logs?: Array<['info' | 'warn' | 'error', string]>
  } = {}
) {
  const listeners = new Map<number, Set<(event: Record<string, unknown>) => void>>()
  const subscribed: number[] = []
  const stopped: number[] = []
  const pushed: ActivityEntry[] = []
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
  // SAFETY: durableActivity only reads getSessionTitle/getDurableWorkspacePath
  // on the session index; anything else it would touch throws TypeError.
  const sessionIndex = {
    getSessionTitle: () => undefined,
    getDurableWorkspacePath: () => workspacePath,
  } as unknown as SessionIndexStore
  // SAFETY: the fake covers only the harness surface durableActivity calls;
  // anything else it would touch would throw TypeError, pinning the seam.
  const typedHarness = harness as unknown as MultiDurableHarness
  const captures = options.captures
  const captureNotification =
    options.captureNotification ??
    (captures
      ? (input: NotificationCapture) => {
          captures.push(input)
        }
      : undefined)
  const logs = options.logs
  const notifications: Array<{
    key: 'notifyAgentStatus' | 'notifyErrors'
    title: string
    body: string
  }> = []
  const activity = createDurableActivity({
    getHarness: async () => typedHarness,
    sessionIndex,
    onUpdate: (entry) => pushed.push(entry),
    captureNotification,
    showSystemNotification: (key, title, body) => notifications.push({ key, title, body }),
    log: logs ? (level, text) => logs.push([level, text]) : undefined,
  })
  const emit = (id: number, event: Record<string, unknown>) => {
    for (const cb of listeners.get(id) ?? []) cb(event)
  }
  return {
    activity,
    subscribed,
    stopped,
    pushed,
    notifications,
    emit,
    resync: () => activity.resync(typedHarness),
  }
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

  it('carries the canonical workspace path instead of deriving a display label in main', async () => {
    const remotePath = 'ssh://opaque-target-id/%2Fsrv%2Fapp'
    world = makeWorld([1], remotePath)
    world.activity.setActive(1)
    world.resync()
    await new Promise((r) => setTimeout(r, 0))

    const entry = world.activity.snapshot()[0]
    expect(entry?.workspacePath).toBe(remotePath)
    expect(entry && 'workspaceLabel' in entry).toBe(false)
  })

  it('removeActivity untracks an error session, pushes the idle removal, and prevents resync revival', async () => {
    world.activity.setActive(2)
    world.resync()
    await new Promise((r) => setTimeout(r, 0))
    world.emit(2, { type: 'extension_error', error: 'boom' })
    expect(world.activity.snapshot().find((e) => e.conversationId === 2)?.status).toBe('error')
    const pushesBeforeRemoval = world.pushed.length

    expect(await world.activity.removeActivity(2)).toBe(true)

    expect(world.activity.snapshot()).toEqual([])
    expect(world.stopped).toEqual([2])
    expect(world.pushed.length).toBe(pushesBeforeRemoval + 1)
    const removal = world.pushed.at(-1)
    expect(removal).toMatchObject({ conversationId: 2, status: 'idle' })
    expect(removal?.reason).toBeUndefined()

    world.resync()
    await new Promise((r) => setTimeout(r, 0))
    expect(world.subscribed.filter((id) => id === 2)).toHaveLength(1)
    expect(world.activity.snapshot()).toEqual([])
  })

  it('restoreActivity re-admits a removed conversation so events reach the tracker again', async () => {
    world.activity.setActive(2)
    world.resync()
    await new Promise((r) => setTimeout(r, 0))
    expect(await world.activity.removeActivity(2)).toBe(true)
    expect(world.activity.snapshot()).toEqual([])

    await world.activity.restoreActivity(2)
    world.emit(2, { type: 'extension_error', error: 'still live' })

    expect(world.subscribed.filter((id) => id === 2)).toHaveLength(2)
    expect(world.activity.snapshot().find((e) => e.conversationId === 2)?.status).toBe('error')
    expect(world.activity.snapshot().find((e) => e.conversationId === 2)?.reason).toBe('still live')
  })

  it('logs capture failures with the session path and error without blocking activity', async () => {
    const logs: Array<['info' | 'warn' | 'error', string]> = []
    world = makeWorld([1], null, {
      logs,
      captureNotification: () => Promise.reject(new Error('sqlite insert failed')),
    })
    world.activity.setActive(1)
    world.activity.setActive(null)
    world.resync()
    await new Promise((r) => setTimeout(r, 0))

    world.emit(1, { type: 'agent_start' })
    world.emit(1, { type: 'agent_settled', aborted: false })
    await new Promise((r) => setTimeout(r, 0))

    expect(logs).toEqual([
      ['warn', '[notifications] capture failed for session durable://1: sqlite insert failed'],
    ])
    expect(world.activity.snapshot()[0]?.status).toBe('unreviewed')
  })

  it('turns a raw background agent_end + agent_settled sequence into a finished capture', async () => {
    const captures: NotificationCapture[] = []
    world = makeWorld([1], null, { captures })
    world.activity.setActive(1)
    world.activity.setActive(null) // opened this run, but no longer foreground
    world.resync()
    await new Promise((r) => setTimeout(r, 0))

    world.emit(1, { type: 'agent_start' })
    world.emit(1, {
      type: 'agent_end',
      willRetry: false,
      messages: [
        { role: 'user', content: 'finish the patch', timestamp: 1 },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'hidden' },
            { type: 'text', text: 'Patch finished.\n\nDetails follow.' },
          ],
          timestamp: 2,
        },
      ],
    })
    world.emit(1, { type: 'agent_settled', aborted: false })

    expect(captures).toHaveLength(1)
    expect(captures[0]).toMatchObject({
      conversationId: 1,
      kind: 'finished',
      snippet: 'Patch finished.',
    })
  })
})

describe('durableActivity — markAllViewed', () => {
  it('settles every unreviewed/error entry to idle and pushes updates', async () => {
    const world = makeWorld([1, 2])
    openN(world.activity, [1, 2])
    world.resync()
    await new Promise((r) => setTimeout(r, 0))

    world.emit(1, { type: 'agent_settled', aborted: false })
    world.emit(2, { type: 'extension_error', error: 'boom' })
    const statuses = new Map(world.activity.snapshot().map((e) => [e.conversationId, e.status]))
    expect(statuses.get(1)).toBe('unreviewed')
    expect(statuses.get(2)).toBe('error')

    world.pushed.length = 0
    world.activity.markAllViewed()

    expect(world.activity.snapshot().every((e) => e.status === 'idle')).toBe(true)
    expect(world.pushed.map((e) => e.conversationId).sort()).toEqual([1, 2])
  })
})
