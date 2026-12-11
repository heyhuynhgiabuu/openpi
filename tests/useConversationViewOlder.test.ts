import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createConversationDeltaBroadcaster } from '../electron/pi/durable/viewProjector'
import { useConversationView } from '../src/hooks/useConversationView'
import type { ConversationViewLoadOlderResult, ConversationViewPatch } from '../src/lib/ipc'
import {
  installConversationViewBridge,
  makeEntry,
  makeView,
} from './helpers/conversationViewBridge'

describe('useConversationView loadOlder', () => {
  let bridge: ReturnType<typeof installConversationViewBridge>
  beforeEach(() => {
    bridge = installConversationViewBridge()
  })
  afterEach(() => bridge.restore())
  const emitPatch = (patch: ConversationViewPatch) => bridge.emitPatch(patch)

  it('preserves evicted entries across live sliding window after loadOlder', async () => {
    const b = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(3, 'e3'), makeEntry(4, 'e4')], {
        hasMoreBefore: true,
        beforeEntryId: 3,
      }),
      { flushMs: 0 }
    )
    bridge.loadOlderSpy.mockResolvedValueOnce({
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
    bridge.loadOlderSpy.mockImplementationOnce(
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
    bridge.loadOlderSpy.mockImplementation(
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
    expect(bridge.loadOlderSpy).toHaveBeenCalledTimes(2)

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
    bridge.loadOlderSpy.mockImplementationOnce(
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

  it('an isBase reset mid-request still clears the loading flag when the request settles', async () => {
    const pending: Array<(res: ConversationViewLoadOlderResult) => void> = []
    bridge.loadOlderSpy.mockImplementation(
      () =>
        new Promise<ConversationViewLoadOlderResult>((resolve) => {
          pending.push(resolve)
        })
    )
    const b = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(5, 'a')], { hasMoreBefore: true, beforeEntryId: 5 }),
      { flushMs: 0 }
    )
    const { hook, dispose } = createRoot((dispose) => ({
      hook: useConversationView(() => 1),
      dispose,
    }))
    flush()
    const stop = b.subscribe(emitPatch)
    flush()
    const load = hook.loadOlder()
    // A base frame (branch switch) bumps the epoch but does not start a new request.
    const bNew = createConversationDeltaBroadcaster(
      makeView(1, [makeEntry(20, 'b')], { hasMoreBefore: true, beforeEntryId: 20 }),
      { flushMs: 0 }
    )
    const stopNew = bNew.subscribe(emitPatch)
    flush()
    pending[0]?.({ entries: [makeEntry(1, 'stale')], hasMoreBefore: false, beforeEntryId: null })
    await load
    flush()
    expect(hook.isLoadingOlder()).toBe(false)
    // Not stuck: the next loadOlder starts a request.
    void hook.loadOlder()
    expect(bridge.loadOlderSpy).toHaveBeenCalledTimes(2)
    stop()
    stopNew()
    b.close()
    bNew.close()
    dispose()
  })
})
