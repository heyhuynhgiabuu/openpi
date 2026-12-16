import { describe, expect, it, vi } from 'vitest'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import { createDurableActivity } from '../electron/session/durableActivity'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

vi.mock('../electron/services/notificationHost', () => ({ showSystemNotification: vi.fn() }))

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('durableActivity admission concurrency & target isolation regressions', () => {
  it('coalesces concurrent parent + subagent starts on an unopened root without losing needs_input', async () => {
    const openIds = new Set<number>()
    const openGate = deferred<boolean>()
    let openCalls = 0
    const harness = {
      listOpenConversationIds: () => [...openIds],
      subscribeEvents: vi.fn(async () => async () => undefined),
      resolveSubagentOwnership: vi.fn(async (id: number) =>
        id === 7 ? { rootConversationId: 1, ownerTaskId: 42 } : null
      ),
    } as unknown as MultiDurableHarness
    // SAFETY: unit fake provides only the sessionIndex lookup methods read by durableActivity.
    const sessionIndex = {
      getSessionTitle: () => 'Root 1',
      getDurableWorkspacePath: () => '/ws',
      isAuthorizedDurableSession: (p: string) => p === 'durable://1',
      getDurableRootConversationId: (p: string) => (p === 'durable://1' ? 1 : null),
      isDurableSessionArchivedOrDeleted: () => false,
    } as unknown as SessionIndexStore

    const activity = createDurableActivity({
      getHarness: async () => harness,
      sessionIndex,
      ensureConversationOpen: async (_h, id) => {
        openCalls += 1
        const ok = await openGate.promise
        if (ok) openIds.add(id)
        return ok
      },
    })

    activity.onPrompt(1, 'start', 'Parent prompt')
    activity.onPrompt(7, 'start', 'Child prompt')
    await new Promise((r) => setTimeout(r, 10))
    openGate.resolve(true)

    await expect
      .poll(() => activity.snapshot().find((e) => e.conversationId === 1)?.status)
      .toBe('needs_input')
    expect(openCalls).toBe(1)

    // Ending only the child prompt MUST keep root at needs_input while parent prompt is still open.
    activity.onPrompt(7, 'end', 'Child prompt')
    await new Promise((r) => setTimeout(r, 20))
    expect(activity.snapshot().find((e) => e.conversationId === 1)?.status).toBe('needs_input')

    activity.onPrompt(1, 'end', 'Parent prompt')
    await expect
      .poll(() => activity.snapshot().find((e) => e.conversationId === 1)?.status)
      .toBe('running')
    await activity.close()
  })

  it('admitConversation waits for an in-flight syncWanted/subscribeEvents before returning', async () => {
    const subscribeGate = deferred<void>()
    let subscribed = false
    const harness = {
      listOpenConversationIds: () => [1],
      subscribeEvents: vi.fn(async () => {
        await subscribeGate.promise
        subscribed = true
        return async () => undefined
      }),
      resolveSubagentOwnership: vi.fn(async (id: number) =>
        id === 7 ? { rootConversationId: 1, ownerTaskId: 42 } : null
      ),
    } as unknown as MultiDurableHarness
    // SAFETY: unit fake provides only the sessionIndex lookup methods read by durableActivity.
    const sessionIndex = {
      getSessionTitle: () => 'Root 1',
      getDurableWorkspacePath: () => '/ws',
      isAuthorizedDurableSession: (p: string) => p === 'durable://1',
      getDurableRootConversationId: (p: string) => (p === 'durable://1' ? 1 : null),
      isDurableSessionArchivedOrDeleted: () => false,
    } as unknown as SessionIndexStore

    const activity = createDurableActivity({ getHarness: async () => harness, sessionIndex })

    activity.onPrompt(1, 'start', 'Parent prompt')
    await expect.poll(() => harness.subscribeEvents).toHaveBeenCalledTimes(1)

    let admitResolved = false
    const admitPromise = activity.admitConversation(7).then((ok) => {
      admitResolved = true
      return ok
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(admitResolved).toBe(false)
    expect(subscribed).toBe(false)

    subscribeGate.resolve()
    expect(await admitPromise).toBe(true)
    expect(subscribed).toBe(true)
    await activity.close()
  })

  it('removeActivity during async ensureConversationOpen never resurrects a ghost row', async () => {
    const openIds = new Set<number>()
    const openGate = deferred<boolean>()
    const harness = {
      listOpenConversationIds: () => [...openIds],
      subscribeEvents: vi.fn(async () => async () => undefined),
    } as unknown as MultiDurableHarness
    // SAFETY: unit fake provides only the sessionIndex lookup methods read by durableActivity.
    const sessionIndex = {
      getSessionTitle: () => 'Root 1',
      getDurableWorkspacePath: () => '/ws',
      isAuthorizedDurableSession: (p: string) => p === 'durable://1',
      getDurableRootConversationId: (p: string) => (p === 'durable://1' ? 1 : null),
      isDurableSessionArchivedOrDeleted: () => false,
    } as unknown as SessionIndexStore

    const activity = createDurableActivity({
      getHarness: async () => harness,
      sessionIndex,
      ensureConversationOpen: async (_h, id) => {
        const ok = await openGate.promise
        if (ok) openIds.add(id)
        return ok
      },
    })

    activity.onPrompt(1, 'start', 'Rehydrated prompt')
    await new Promise((r) => setTimeout(r, 10))
    await activity.removeActivity(1)
    openGate.resolve(true)
    await new Promise((r) => setTimeout(r, 20))

    expect(activity.snapshot().find((e) => e.conversationId === 1)).toBeUndefined()
    await activity.close()
  })

  it('deleted pre-migration fork does not fall through to live root conversation', async () => {
    const harness = {
      listOpenConversationIds: () => [1],
      subscribeEvents: vi.fn(async () => async () => undefined),
    } as unknown as MultiDurableHarness
    // SAFETY: unit fake models deleted fork 5 pointing to live root 1.
    const sessionIndex = {
      getSessionTitle: () => 'Root 1',
      getDurableWorkspacePath: () => '/ws',
      isAuthorizedDurableSession: (p: string) => p === 'durable://1',
      getDurableRootConversationId: (p: string) =>
        p === 'durable://5' || p === 'durable://1' ? 1 : null,
      isDurableSessionArchivedOrDeleted: (p: string) => p === 'durable://5',
    } as unknown as SessionIndexStore

    const activity = createDurableActivity({ getHarness: async () => harness, sessionIndex })

    activity.onPrompt(5, 'start', 'Deleted fork prompt')
    await new Promise((r) => setTimeout(r, 20))
    expect(activity.snapshot().find((e) => e.conversationId === 1)).toBeUndefined()
    await activity.close()
  })

  it('admitConversation waits for an in-flight subscribeEvents started by resync()', async () => {
    const subscribeGate = deferred<void>()
    let subscribed = false
    // SAFETY: unit fake provides only the harness methods read by durableActivity.
    const harness = {
      listOpenConversationIds: () => [1],
      subscribeEvents: vi.fn(async () => {
        await subscribeGate.promise
        subscribed = true
        return async () => undefined
      }),
    } as unknown as MultiDurableHarness
    // SAFETY: unit fake provides only the sessionIndex lookup methods read by durableActivity.
    const sessionIndex = {
      getSessionTitle: () => 'Root 1',
      getDurableWorkspacePath: () => '/ws',
      isAuthorizedDurableSession: (p: string) => p === 'durable://1',
      getDurableRootConversationId: (p: string) => (p === 'durable://1' ? 1 : null),
      isDurableSessionArchivedOrDeleted: () => false,
    } as unknown as SessionIndexStore

    const activity = createDurableActivity({ getHarness: async () => harness, sessionIndex })
    activity.setActive(1)
    activity.resync(harness)
    await expect.poll(() => harness.subscribeEvents).toHaveBeenCalledTimes(1)

    let admitResolved = false
    const admitPromise = activity.admitConversation(1).then((ok) => {
      admitResolved = true
      return ok
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(admitResolved).toBe(false)
    expect(subscribed).toBe(false)

    subscribeGate.resolve()
    expect(await admitPromise).toBe(true)
    expect(subscribed).toBe(true)
    expect(harness.subscribeEvents).toHaveBeenCalledTimes(1)
    await activity.close()
  })

  it('admitConversation promotes an older idle conversation past MAX_TRACKED_IDLE instead of evicting it', async () => {
    const ids = Array.from({ length: 18 }, (_, i) => i + 1)
    const listeners = new Map<number, (event: Record<string, unknown>) => void>()
    const stopSpy = vi.fn(async () => undefined)
    // SAFETY: unit fake provides only the harness methods read by durableActivity.
    const harness = {
      listOpenConversationIds: () => ids,
      subscribeEvents: vi.fn(async (id: number, cb: (event: Record<string, unknown>) => void) => {
        listeners.set(id, cb)
        return async () => {
          listeners.delete(id)
          await stopSpy()
        }
      }),
    } as unknown as MultiDurableHarness
    // SAFETY: unit fake provides only the sessionIndex lookup methods read by durableActivity.
    const sessionIndex = {
      getSessionTitle: (p: string) => p,
      getDurableWorkspacePath: () => '/ws',
      isAuthorizedDurableSession: () => true,
      getDurableRootConversationId: (p: string) => Number(p.replace('durable://', '')),
      isDurableSessionArchivedOrDeleted: () => false,
    } as unknown as SessionIndexStore

    const activity = createDurableActivity({ getHarness: async () => harness, sessionIndex })
    activity.setActive(1)
    activity.setActive(null)
    activity.resync(harness)
    await expect.poll(() => listeners.has(1)).toBe(true)
    // Put conv 1 into unreviewed so it survives while 16 newer idle conversations open.
    listeners.get(1)?.({ type: 'agent_start' })
    listeners.get(1)?.({ type: 'agent_settled' })
    await expect
      .poll(() => activity.snapshot().find((e) => e.conversationId === 1)?.status)
      .toBe('unreviewed')
    for (let id = 2; id <= 17; id += 1) activity.setActive(id)
    activity.setActive(null)
    activity.resync(harness)
    await expect.poll(() => listeners.has(17)).toBe(true)

    // Settle conv 1 back to idle, then admit it — must stay tracked and subscribed.
    activity.markAllViewed()
    expect(await activity.admitConversation(1)).toBe(true)
    expect(activity.snapshot().some((e) => e.conversationId === 1)).toBe(true)
    expect(listeners.has(1)).toBe(true)
    await activity.close()
  })
})
