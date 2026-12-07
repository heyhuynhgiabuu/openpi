import { describe, expect, it } from 'vitest'
import { sessionEventSchema } from '../src/lib/ipc'
import { applySessionEvent } from '../src/lib/sessionEvents'
import type { Message } from '../src/types/session'

describe('a tool result for a message that is no longer the last one (#76)', () => {
  const assistant = (id: string, timestamp: number): Message => ({
    id,
    role: 'assistant',
    text: '',
    timestamp,
    toolCards: [
      { toolCallId: id, toolName: 'bash', args: {}, output: '', isError: false, streaming: true },
    ],
  })
  const user: Message = { id: 'u-1', role: 'user', text: 'next', toolCards: [], timestamp: 2 }

  const toolEnd = (toolCallId: string, text: string, isError = false) =>
    sessionEventSchema.parse({
      type: 'tool_execution_end',
      toolCallId,
      toolName: 'bash',
      result: { content: [{ type: 'text', text }] },
      isError,
    })

  const toolUpdate = (toolCallId: string, text: string, details?: Record<string, unknown>) => {
    const raw: Record<string, unknown> = {
      type: 'tool_execution_update',
      toolCallId,
      toolName: 'bash',
      args: {},
      partialResult: { content: [{ type: 'text', text }] },
    }
    if (details) raw.details = details
    return sessionEventSchema.parse(raw)
  }

  it('fills the card in the assistant message that owns the toolCallId', () => {
    // Only `messages.at(-1)` used to be considered, so a tool finishing after the user had already
    // sent the next message updated nothing: the card stayed empty until a reload. The repair has
    // to find the owning message by toolCallId.
    const messages = [assistant('call-1', 1), user]
    const next = applySessionEvent(messages, toolEnd('call-1', 'DONE'))
    const cards = next.flatMap((message) => ('toolCards' in message ? message.toolCards : []))

    expect(cards[0]?.output).toBe('DONE')
    expect(cards[0]?.streaming).toBe(false)
  })

  it('fills the owning card from a tool_execution_update, not just the last message', () => {
    // The update branch was rewritten with no positive test at all: making it a no-op left the
    // whole suite green. A partial result has to reach a card that is no longer last, same as end.
    const messages = [assistant('call-1', 1), user]
    const next = applySessionEvent(messages, toolUpdate('call-1', 'PARTIAL'))
    const cards = next.flatMap((message) => ('toolCards' in message ? message.toolCards : []))

    expect(cards[0]?.output).toBe('PARTIAL')
  })

  it('patches the newest owner when two messages carry the same toolCallId', () => {
    // The scan runs backwards because the newest owner is the current turn. A server that reuses
    // an id, or a reopened session that re-appends a card, otherwise sends the result into an
    // earlier turn. Pinned because reversing the loop left the whole suite green.
    const duplicated = (id: string, timestamp: number, marker: string): Message => ({
      id,
      role: 'assistant',
      text: marker,
      timestamp,
      toolCards: [
        {
          toolCallId: 'call-1',
          toolName: 'bash',
          args: {},
          output: '',
          isError: false,
          streaming: true,
        },
      ],
    })
    const messages = [duplicated('a-1', 1, 'older'), duplicated('a-2', 2, 'newer')]
    const next = applySessionEvent(messages, toolEnd('call-1', 'NEWEST'))
    const outputs = next.flatMap((message) =>
      'toolCards' in message ? message.toolCards[0]?.output : []
    )

    expect(outputs).toEqual(['', 'NEWEST'])
  })

  it('still patches the CURRENT message for a provider that sends an empty id', () => {
    // The floor stops an empty id reaching an older turn. It must not stop it reaching the
    // current one: `if (toolCallId === '') return null` survived the whole suite, so a one-step
    // slip at the floor would leave every card from such a provider spinning forever, silently.
    const messages: Message[] = [
      user,
      {
        id: 'a-2',
        role: 'assistant',
        text: '',
        timestamp: 3,
        toolCards: [
          {
            toolCallId: '',
            toolName: 'bash',
            args: {},
            output: '',
            isError: false,
            streaming: true,
          },
        ],
      },
    ]
    const next = applySessionEvent(messages, toolEnd('', 'EMPTY-ID DONE'))
    const cards = next.flatMap((message) => ('toolCards' in message ? message.toolCards : []))

    expect(cards.at(-1)?.output).toBe('EMPTY-ID DONE')
    expect(cards.at(-1)?.streaming).toBe(false)
  })

  it('carries details from a tool_execution_update, which the task row reads', () => {
    // The update branch was rewritten here; replacing its merge with `{ ...card, output }` left
    // the whole suite green, and the task row reads `details` for `task_id` and `phase`.
    const messages = [assistant('call-1', 1), user]
    const next = applySessionEvent(
      messages,
      toolUpdate('call-1', 'P', { task_id: 'mv-task', phase: 'running' })
    )
    const cards = next.flatMap((message) => ('toolCards' in message ? message.toolCards : []))

    expect(cards[0]?.details).toEqual({ task_id: 'mv-task', phase: 'running' })
  })

  it('does not let an empty toolCallId patch an earlier turn', () => {
    // Providers that send no id give every call `""`. Scanning back for one would find an older
    // turn's card and overwrite a finished result with this turn's -- a regression the scan
    // introduced. An empty id may only patch the current message.
    const older = assistant('', 1)
    const messages = [older, user]
    const next = applySessionEvent(messages, toolEnd('', 'NEW'))
    const cards = next.flatMap((message) => ('toolCards' in message ? message.toolCards : []))

    // The older turn's card is untouched, and the user message is not an assistant card.
    expect(cards[0]?.output).toBe('')
  })
})
