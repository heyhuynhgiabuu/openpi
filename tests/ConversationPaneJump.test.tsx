import { cleanup, render } from '@solidjs/testing-library'
import type { JSX } from '@solidjs/web'
import { createSignal, flush, For } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { Message } from '../src/types/session'

const scrollToIndex = vi.fn()

// jsdom has no layout, so stand in for virtua's VList: render every item and expose a handle
// whose scrollToIndex calls are recorded.
vi.mock('virtua/solid', () => ({
  VList: (props: {
    data: readonly unknown[]
    ref?: (handle: unknown) => void
    children: (item: unknown, index: () => number) => JSX.Element
  }) => {
    props.ref?.({
      scrollToIndex,
      scrollOffset: 0,
      scrollSize: 0,
      viewportSize: 0,
    })
    return <div>{<For each={props.data}>{(item, index) => props.children(item, index)}</For>}</div>
  },
}))

const { ConversationPane } = await import('../src/components/conversation/ConversationPane')

function msg(id: string, role: 'user' | 'assistant', text: string): Message {
  return { id, role, text, toolCards: [] }
}

afterEach(() => {
  cleanup()
  scrollToIndex.mockClear()
})

describe('ConversationPane Session Map jump', () => {
  it('jumps once per request and does not re-jump as the conversation streams', () => {
    const [messages, setMessages] = createSignal<Message[]>([
      msg('u1', 'user', 'first question'),
      msg('a1', 'assistant', 'first answer'),
      msg('u2', 'user', 'second question'),
      msg('a2', 'assistant', 'streaming'),
    ])
    const [target, setTarget] = createSignal<string | null>(null)
    render(() => (
      <ConversationPane
        messages={messages()}
        workspaceName="ws"
        workspaceSummary={null}
        activeSessionPath="durable://1"
        setBottomRef={() => undefined}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        isStreaming
        scrollToMessageId={target()}
      />
    ))
    flush()

    setTarget('u1:1')
    flush()
    const jumps = () => scrollToIndex.mock.calls.filter(([, opts]) => opts?.align === 'start')
    expect(jumps()).toHaveLength(1)
    expect(jumps()[0]?.[0]).toBe(0)

    // Streaming must not pull the viewport back to the old target: neither text deltas nor new
    // messages (another assistant message in a tool-using turn, or the next turn).
    setMessages((prev) => [...prev.slice(0, 3), msg('a2', 'assistant', 'streaming more')])
    flush()
    setMessages((prev) => [...prev, msg('a2b', 'assistant', 'after a tool call')])
    flush()
    setMessages((prev) => [...prev, msg('u3', 'user', 'next'), msg('a3', 'assistant', 'answer')])
    flush()
    expect(jumps()).toHaveLength(1)

    // A new request (Session Map adds a fresh nonce) jumps again, even to the same message.
    setTarget('u1:2')
    flush()
    expect(jumps()).toHaveLength(2)
  })

  it('jumps when a requested message arrives after the request', () => {
    const [messages, setMessages] = createSignal<Message[]>([msg('u1', 'user', 'q')])
    render(() => (
      <ConversationPane
        messages={messages()}
        workspaceName="ws"
        workspaceSummary={null}
        activeSessionPath="durable://1"
        setBottomRef={() => undefined}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        isStreaming={false}
        scrollToMessageId="u9:1"
      />
    ))
    flush()
    const jumps = () => scrollToIndex.mock.calls.filter(([, opts]) => opts?.align === 'start')
    expect(jumps()).toHaveLength(0)
    setMessages((prev) => [...prev, msg('u9', 'user', 'later')])
    flush()
    expect(jumps()).toHaveLength(1)
  })
})
