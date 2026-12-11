import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConversationDeltaBroadcaster } from '../electron/pi/durable/viewProjector'
import { useConversationView } from '../src/hooks/useConversationView'
import type {
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  OpenPiConversationEntry,
  OpenPiConversationView,
} from '../src/lib/ipc'

function makeEntry(id: number, text: string): OpenPiConversationEntry {
  return { id, kind: 'user', role: 'user', timestamp: 1000 + id, content: [{ type: 'text', text }] }
}

function makeView(
  id: number,
  entries: OpenPiConversationEntry[] = [],
  extra: Partial<OpenPiConversationView> = {}
): OpenPiConversationView {
  return {
    conversationId: id,
    sessionId: `durable-${id}`,
    sessionName: `Session ${id}`,
    cwd: '/tmp/workspace',
    status: 'idle',
    model: null,
    thinkingLevel: 'medium',
    entries,
    hasMoreBefore: false,
    beforeEntryId: null,
    live: { tools: [], nestedTools: [], compactions: [] },
    queue: { steering: [], followUp: [] },
    subagents: [],
    ...extra,
  }
}

describe('useConversationView', () => {
  let patchListeners: Set<(patch: ConversationViewPatch) => void>
  let subscribeSpy: ReturnType<typeof vi.fn>
  let unsubscribeSpy: ReturnType<typeof vi.fn>
  let loadOlderSpy: ReturnType<typeof vi.fn>
  let savedWindow: unknown

  beforeEach(() => {
    patchListeners = new Set()
    subscribeSpy = vi.fn(async () => ({ conversationId: 1, subscribed: true }))
    unsubscribeSpy = vi.fn(async () => undefined)
    loadOlderSpy = vi.fn(async (): Promise<ConversationViewLoadOlderResult> => ({
      entries: [],
      hasMoreBefore: false,
      beforeEntryId: null,
    }))
    savedWindow = (globalThis as Record<string, unknown>).window
    ;(globalThis as Record<string, unknown>).window = {
      openpi: {
        onConversationViewPatch: (cb: (patch: ConversationViewPatch) => void) => {
          patchListeners.add(cb)
          return () => patchListeners.delete(cb)
        },
        subscribeConversationView: subscribeSpy,
        unsubscribeConversationView: unsubscribeSpy,
        loadOlderConversationEntries: loadOlderSpy,
      },
    }
  })

  afterEach(() => {
    ;(globalThis as Record<string, unknown>).window = savedWindow
  })

  const emitPatch = (patch: ConversationViewPatch) => {
    for (const cb of [...patchListeners]) cb(patch)
  }

  it('runs cleanup on conversationId switch (Solid 2 returned cleanup) and ignores stale patches', () => {
    const b1 = createConversationDeltaBroadcaster(makeView(1, [makeEntry(1, 'first')]), {
      flushMs: 0,
    })
    const b2 = createConversationDeltaBroadcaster(makeView(2, [makeEntry(10, 'second')]), {
      flushMs: 0,
    })

    const { setId, hook, dispose } = createRoot((dispose) => {
      const [id, setId] = createSignal<number | null>(1)
      const hook = useConversationView(id)
      return { setId, hook, dispose }
    })

    flush()
    expect(subscribeSpy).toHaveBeenCalledWith(1)
    const stop1 = b1.subscribe(emitPatch)
    flush()
    expect(hook.messages().map((m) => m.id)).toEqual(['1'])

    // Switch 1 -> 2: cleanup for 1 must run immediately.
    setId(2)
    flush()
    expect(unsubscribeSpy).toHaveBeenCalledWith(1)
    expect(subscribeSpy).toHaveBeenCalledWith(2)

    const stop2 = b2.subscribe(emitPatch)
    flush()
    expect(hook.messages().map((m) => m.id)).toEqual(['10'])

    // Late patch from conversation 1 must not overwrite conversation 2.
    b1.update(makeView(1, [makeEntry(1, 'first'), makeEntry(2, 'stale')]))
    flush()
    expect(hook.messages().map((m) => m.id)).toEqual(['10'])

    // Switch 2 -> null: cleanup for 2 must run immediately.
    setId(null)
    flush()
    expect(unsubscribeSpy).toHaveBeenCalledWith(2)
    expect(hook.messages()).toEqual([])

    stop1()
    stop2()
    b1.close()
    b2.close()
    dispose()
  })

  it('preserves evicted entries across live sliding window after loadOlder', async () => {
    const b = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(3, 'e3'), makeEntry(4, 'e4')], {
        hasMoreBefore: true,
        beforeEntryId: 3,
      }),
      { flushMs: 0 }
    )
    loadOlderSpy.mockResolvedValueOnce({
      entries: [makeEntry(1, 'e1'), makeEntry(2, 'e2')],
      hasMoreBefore: false,
      beforeEntryId: null,
    })

    const { hook, dispose } = createRoot((dispose) => ({
      hook: useConversationView(() => 1),
      dispose,
    }))
    flush()
    const stop = b.subscribe(emitPatch)
    flush()

    await hook.loadOlder()
    flush()
    expect(hook.messages().map((m) => m.id)).toEqual(['1', '2', '3', '4'])

    // Live window slides forward, evicting entry 3 while adding entry 5.
    b.update(
      makeView(1, [makeEntry(4, 'e4'), makeEntry(5, 'e5')], {
        hasMoreBefore: true,
        beforeEntryId: 4,
      })
    )
    flush()
    expect(hook.messages().map((m) => m.id)).toEqual(['1', '2', '3', '4', '5'])

    stop()
    b.close()
    dispose()
  })

  it('discards in-flight loadOlder resolution when an isBase reset arrives mid-request', async () => {
    const b = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(5, 'branch-a')], { hasMoreBefore: true, beforeEntryId: 5 }),
      { flushMs: 0 }
    )
    const deferred: { resolve: ((res: ConversationViewLoadOlderResult) => void) | null } = {
      resolve: null,
    }
    loadOlderSpy.mockImplementationOnce(
      () =>
        new Promise<ConversationViewLoadOlderResult>((resolve) => {
          deferred.resolve = resolve
        })
    )

    const { hook, dispose } = createRoot((dispose) => ({
      hook: useConversationView(() => 1),
      dispose,
    }))
    flush()
    const stop = b.subscribe(emitPatch)
    flush()

    const loadPromise = hook.loadOlder()
    // Branch switch emits a new base frame while loadOlder is in flight.
    const bNew = createConversationDeltaBroadcaster(makeView(1, [makeEntry(20, 'branch-b')]), {
      flushMs: 0,
    })
    const stopNew = bNew.subscribe(emitPatch)
    flush()

    deferred.resolve?.({
      entries: [makeEntry(1, 'stale-branch-a')],
      hasMoreBefore: false,
      beforeEntryId: null,
    })
    await loadPromise
    flush()

    expect(hook.messages().map((m) => m.id)).toEqual(['20'])
    stop()
    stopNew()
    b.close()
    bNew.close()
    dispose()
  })

  it('a stale loadOlder from a switched-away conversation does not clear the new one', async () => {
    const pending: Array<(res: ConversationViewLoadOlderResult) => void> = []
    loadOlderSpy.mockImplementation(
      () =>
        new Promise<ConversationViewLoadOlderResult>((resolve) => {
          pending.push(resolve)
        })
    )
    const b1 = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(5, 'a')], { hasMoreBefore: true, beforeEntryId: 5 }),
      { flushMs: 0 }
    )
    const b2 = createConversationDeltaBroadcaster(
      makeView(2, [makeEntry(50, 'b')], { hasMoreBefore: true, beforeEntryId: 50 }),
      { flushMs: 0 }
    )
    const { setId, hook, dispose } = createRoot((dispose) => {
      const [id, setId] = createSignal<number | null>(1)
      return { setId, hook: useConversationView(id), dispose }
    })
    flush()
    const stop1 = b1.subscribe(emitPatch)
    flush()
    const loadA = hook.loadOlder()

    setId(2)
    flush()
    const stop2 = b2.subscribe(emitPatch)
    flush()
    const loadB = hook.loadOlder()
    flush()
    expect(hook.isLoadingOlder()).toBe(true)

    // A's request settles while B's is still pending.
    pending[0]?.({ entries: [makeEntry(1, 'stale-a')], hasMoreBefore: false, beforeEntryId: null })
    await loadA
    flush()
    expect(hook.isLoadingOlder()).toBe(true)
    // B is still in flight, so a second call must not start an overlapping request.
    void hook.loadOlder()
    expect(loadOlderSpy).toHaveBeenCalledTimes(2)

    pending[1]?.({ entries: [makeEntry(40, 'older-b')], hasMoreBefore: false, beforeEntryId: null })
    await loadB
    flush()
    expect(hook.isLoadingOlder()).toBe(false)
    expect(hook.messages().map((m) => m.id)).toEqual(['40', '50'])

    stop1()
    stop2()
    b1.close()
    b2.close()
    dispose()
  })

  it('resubscribes on incremental sequence gap but does not loop on a corrupt isBase frame', () => {
    const { dispose } = createRoot((dispose) => ({
      hook: useConversationView(() => 1),
      dispose,
    }))
    flush()
    expect(subscribeSpy).toHaveBeenCalledTimes(1)

    // Incremental patch before base throws -> triggers one resync subscribe.
    emitPatch({ conversationId: 1, seq: 2, isBase: false, ops: [] })
    expect(subscribeSpy).toHaveBeenCalledTimes(2)

    // Failing isBase frame must NOT re-subscribe (prevents infinite loop).
    emitPatch({ conversationId: 1, seq: 1, isBase: true, ops: [{ invalid: true }] })
    expect(subscribeSpy).toHaveBeenCalledTimes(2)

    dispose()
  })

  it('preserves entries evicted while the first loadOlder request is still pending', async () => {
    const b = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(3, 'e3'), makeEntry(4, 'e4')], {
        hasMoreBefore: true,
        beforeEntryId: 3,
      }),
      { flushMs: 0 }
    )
    const deferred: { resolve: ((res: ConversationViewLoadOlderResult) => void) | null } = {
      resolve: null,
    }
    loadOlderSpy.mockImplementationOnce(
      () =>
        new Promise<ConversationViewLoadOlderResult>((resolve) => {
          deferred.resolve = resolve
        })
    )

    const { hook, dispose } = createRoot((dispose) => ({
      hook: useConversationView(() => 1),
      dispose,
    }))
    flush()
    const stop = b.subscribe(emitPatch)
    flush()

    const loadPromise = hook.loadOlder()
    // Live window slides forward BEFORE the first loadOlder resolves, evicting entry 3.
    b.update(
      makeView(1, [makeEntry(4, 'e4'), makeEntry(5, 'e5')], {
        hasMoreBefore: true,
        beforeEntryId: 4,
      })
    )
    flush()

    deferred.resolve?.({
      entries: [makeEntry(1, 'e1'), makeEntry(2, 'e2')],
      hasMoreBefore: false,
      beforeEntryId: null,
    })
    await loadPromise
    flush()

    expect(hook.messages().map((m) => m.id)).toEqual(['1', '2', '3', '4', '5'])
    stop()
    b.close()
    dispose()
  })
})
