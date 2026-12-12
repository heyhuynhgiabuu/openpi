import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createConversationDeltaBroadcaster } from '../electron/pi/durable/viewProjector'
import { useConversationView } from '../src/hooks/useConversationView'
import {
  installConversationViewBridge,
  makeEntry,
  makeView,
} from './helpers/conversationViewBridge'

/**
 * The main pane and a subagent inspector tab can both show the same conversation in one
 * window. Main keys the live subscription per window + conversation, so one consumer leaving
 * must not end it for the other.
 */
describe('useConversationView shared subscription', () => {
  let bridge: ReturnType<typeof installConversationViewBridge>
  // The holder count is module-level: dispose every root, even after a failed assertion.
  let roots: (() => void)[] = []
  beforeEach(() => {
    bridge = installConversationViewBridge()
    roots = []
  })
  afterEach(() => {
    for (const dispose of roots) dispose()
    flush()
    bridge.restore()
  })

  const mount = (initial: number | null) =>
    createRoot((dispose) => {
      const [id, setId] = createSignal<number | null>(initial)
      const hook = useConversationView(id)
      let disposed = false
      const once = () => {
        if (disposed) return
        disposed = true
        dispose()
      }
      roots.push(once)
      return { setId, hook, dispose: once }
    })

  it('keeps the subscription while another consumer still shows the conversation', () => {
    const mainPane = mount(7)
    const inspector = mount(7)
    flush()
    // Each consumer asks for a fresh base so the newcomer gets a snapshot.
    expect(bridge.subscribeSpy).toHaveBeenCalledTimes(2)

    inspector.dispose()
    flush()
    expect(bridge.unsubscribeSpy).not.toHaveBeenCalled()

    mainPane.dispose()
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledTimes(1)
    expect(bridge.unsubscribeSpy).toHaveBeenCalledWith(7)
  })

  it('a consumer switching away from a shared conversation leaves it subscribed', () => {
    const mainPane = mount(7)
    const inspector = mount(7)
    flush()
    inspector.setId(8)
    flush()
    expect(bridge.unsubscribeSpy).not.toHaveBeenCalledWith(7)
    expect(bridge.subscribeSpy).toHaveBeenCalledWith(8)

    mainPane.dispose()
    inspector.dispose()
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledWith(7)
    expect(bridge.unsubscribeSpy).toHaveBeenCalledWith(8)
  })

  it('a single consumer still unsubscribes as before', () => {
    const only = mount(7)
    flush()
    only.dispose()
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledWith(7)
  })

  it('A -> B -> A on one consumer leaves exactly one live holder of A', () => {
    const view = mount(7)
    flush()
    view.setId(8)
    flush()
    view.setId(7)
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledTimes(2)
    expect(bridge.unsubscribeSpy).toHaveBeenNthCalledWith(1, 7)
    expect(bridge.unsubscribeSpy).toHaveBeenNthCalledWith(2, 8)
    view.dispose()
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledTimes(3)
    expect(bridge.unsubscribeSpy).toHaveBeenNthCalledWith(3, 7)
  })

  it('a sequence-gap resync re-subscribes without adding a holder', () => {
    const mainPane = mount(7)
    const inspector = mount(7)
    flush()
    // An incremental patch with no base fails to apply, so each consumer resyncs.
    bridge.emitPatch({ conversationId: 7, seq: 5, isBase: false, ops: [] })
    expect(bridge.subscribeSpy).toHaveBeenCalledTimes(4)

    inspector.dispose()
    flush()
    expect(bridge.unsubscribeSpy).not.toHaveBeenCalled()
    mainPane.dispose()
    flush()
    expect(bridge.unsubscribeSpy).toHaveBeenCalledTimes(1)
  })

  it('the remaining view keeps receiving live updates after the other leaves', () => {
    // Fake main: patches reach the window only while conversation 7 is subscribed.
    const lastCall = (spy: { mock: { invocationCallOrder: number[] } }) => {
      const order = spy.mock.invocationCallOrder
      return order.length > 0 ? order[order.length - 1] : 0
    }
    const subscribed = () => lastCall(bridge.subscribeSpy) > lastCall(bridge.unsubscribeSpy)
    const main = createConversationDeltaBroadcaster(makeView(7, [makeEntry(1, 'first')]), {
      flushMs: 0,
    })

    const mainPane = mount(7)
    const inspector = mount(7)
    flush()
    const stop = main.subscribe((patch) => {
      if (subscribed()) bridge.emitPatch(patch)
    })
    flush()
    expect(mainPane.hook.messages().map((m) => m.id)).toEqual(['1'])

    inspector.dispose()
    flush()
    main.update(makeView(7, [makeEntry(1, 'first'), makeEntry(2, 'live')]))
    flush()
    expect(mainPane.hook.messages().map((m) => m.id)).toEqual(['1', '2'])
    stop()
    main.close()
  })
})
