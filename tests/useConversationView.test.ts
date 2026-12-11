import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createConversationDeltaBroadcaster } from '../electron/pi/durable/viewProjector'
import { useConversationView } from '../src/hooks/useConversationView'
import type { ConversationViewPatch } from '../src/lib/ipc'
import {
  installConversationViewBridge,
  makeEntry,
  makeView,
} from './helpers/conversationViewBridge'

describe('useConversationView', () => {
  let bridge: ReturnType<typeof installConversationViewBridge>
  beforeEach(() => {
    bridge = installConversationViewBridge()
  })
  afterEach(() => bridge.restore())
  const emitPatch = (patch: ConversationViewPatch) => bridge.emitPatch(patch)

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
    expect(bridge.subscribeSpy).toHaveBeenCalledWith(1)
    const stop1 = b1.subscribe(emitPatch)
    flush()
    expect(hook.messages().map((m) => m.id)).toEqual(['1'])

    // Switch 1 -> 2: cleanup for 1 must run immediately.
    setId(2)
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledWith(1)
    expect(bridge.subscribeSpy).toHaveBeenCalledWith(2)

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
    expect(bridge.unsubscribeSpy).toHaveBeenCalledWith(2)
    expect(hook.messages()).toEqual([])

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
    expect(bridge.subscribeSpy).toHaveBeenCalledTimes(1)

    // Incremental patch before base throws -> triggers one resync subscribe.
    emitPatch({ conversationId: 1, seq: 2, isBase: false, ops: [] })
    expect(bridge.subscribeSpy).toHaveBeenCalledTimes(2)

    // Failing isBase frame must NOT re-subscribe (prevents infinite loop).
    emitPatch({ conversationId: 1, seq: 1, isBase: true, ops: [{ invalid: true }] })
    expect(bridge.subscribeSpy).toHaveBeenCalledTimes(2)

    dispose()
  })
})
