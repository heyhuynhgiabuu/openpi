import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useConversationView } from '../src/hooks/useConversationView'
import { installConversationViewBridge } from './helpers/conversationViewBridge'

/**
 * The main pane and a subagent inspector tab can both show the same conversation in one
 * window. Main keys the live subscription per window + conversation, so one consumer leaving
 * must not end it for the other.
 */
describe('useConversationView shared subscription', () => {
  let bridge: ReturnType<typeof installConversationViewBridge>
  beforeEach(() => {
    bridge = installConversationViewBridge()
  })
  afterEach(() => bridge.restore())

  const mount = (initial: number | null) =>
    createRoot((dispose) => {
      const [id, setId] = createSignal<number | null>(initial)
      useConversationView(id)
      return { setId, dispose }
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
})
