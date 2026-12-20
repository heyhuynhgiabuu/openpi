/**
 * pwa/LiveView — live durable OpenPiConversationView stream over /api/events (`view_patch`),
 * with fallback to the legacy SDK event feed when no durable view is active.
 */
import { For, Show, createMemo, createSignal, onSettled } from 'solid-js'
import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'
import { createConversationViewClient } from '../src/lib/conversationViewClient'
import {
  conversationViewPatchSchema,
  type OpenPiConversationView,
} from '../src/lib/ipc/conversationView'
import type { Message } from '../src/types/session'
import { RemoteComposer } from './RemoteComposer'
import { openEventStream, type SseStatus } from './sse'

interface LiveEvent {
  key: number
  type: string
  summary: string
  detail?: string
}

const VISIBLE = [
  'agent_start',
  'agent_end',
  'tool_execution_start',
  'tool_execution_end',
  'queue_update',
]

function summarize(
  type: string,
  data: Record<string, unknown>
): { summary: string; detail?: string } {
  if (type === 'agent_start') return { summary: 'Agent started' }
  if (type === 'agent_end') {
    const error = typeof data.finalError === 'string' ? data.finalError : undefined
    return { summary: error ? `Agent failed: ${error}` : 'Agent finished' }
  }
  if (type.startsWith('tool_execution')) {
    const tool = typeof data.toolName === 'string' ? data.toolName : 'tool'
    const args =
      typeof data.args === 'object' && data.args !== null ? JSON.stringify(data.args) : ''
    return {
      summary: `${type === 'tool_execution_start' ? '→' : '✓'} ${tool}`,
      detail: args ? args.slice(0, 140) : undefined,
    }
  }
  if (type === 'queue_update') return { summary: 'Message queue updated' }
  return { summary: type }
}

const STATUS_LABEL: Record<SseStatus, string> = {
  connecting: 'connecting…',
  connected: 'streaming',
  reconnecting: 'reconnecting…',
  closed: 'offline',
}

interface LiveViewProps {
  controlEnabled: boolean
  hasActiveSession: boolean
  onUnauthenticated: () => void
}

function renderMessagePreview(message: Message): {
  label: string
  text: string
  tools: Array<{ id: string; name: string; status: string; preview: string }>
} {
  if (message.role === 'system') {
    return { label: message.kind, text: message.text, tools: [] }
  }
  if (message.role === 'extension') {
    return { label: 'extension', text: message.text, tools: [] }
  }
  return {
    label:
      message.role === 'user' ? 'you' : message.streaming ? 'assistant · streaming' : 'assistant',
    text: message.text,
    tools: message.toolCards.map((card) => ({
      id: card.toolCallId,
      name: card.toolName,
      status: card.streaming ? 'running' : card.isError ? 'error' : 'done',
      preview: card.output.slice(0, 160),
    })),
  }
}

export function LiveView(props: LiveViewProps) {
  const [view, setView] = createSignal<OpenPiConversationView | null>(null)
  const [events, setEvents] = createSignal<LiveEvent[]>([])
  const [status, setStatus] = createSignal<SseStatus>('connecting')
  let counter = 0

  onSettled(() => {
    const viewClient = createConversationViewClient()
    let disposed = false
    let closeStream: (() => void) | null = null
    let restartTimer: ReturnType<typeof setTimeout> | null = null
    let resyncDelayMs = 500

    const scheduleRestart = (): void => {
      if (disposed || restartTimer !== null) return
      closeStream?.()
      closeStream = null
      viewClient.reset()
      setStatus('reconnecting')
      const delay = resyncDelayMs
      resyncDelayMs = Math.min(resyncDelayMs * 2, 10_000)
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (!disposed) connect()
      }, delay)
    }

    const connect = (): void => {
      if (disposed) return
      closeStream = openEventStream(
        (frame) => {
          if (frame.event === 'unauthorized') {
            props.onUnauthenticated()
            return
          }
          if (frame.event === 'view_reset') {
            viewClient.reset()
            setView(null)
            return
          }
          if (frame.event === 'view_patch') {
            const parsed = conversationViewPatchSchema.safeParse(frame.data)
            if (!parsed.success) {
              scheduleRestart()
              return
            }
            try {
              const next = viewClient.apply(parsed.data)
              if (parsed.data.isBase) resyncDelayMs = 500
              setView(next)
            } catch {
              scheduleRestart()
            }
            return
          }
          const data = (frame.data ?? {}) as Record<string, unknown>
          if (!VISIBLE.includes(frame.event)) return
          const { summary, detail } = summarize(frame.event, data)
          setEvents((previous) =>
            [{ key: ++counter, type: frame.event, summary, detail }, ...previous].slice(0, 100)
          )
        },
        (nextStatus) => {
          if (nextStatus === 'reconnecting' || nextStatus === 'closed') {
            viewClient.reset()
            setView(null)
          }
          setStatus(nextStatus)
        }
      )
    }

    connect()
    return () => {
      disposed = true
      if (restartTimer !== null) clearTimeout(restartTimer)
      viewClient.reset()
      closeStream?.()
    }
  })

  const durableMessages = createMemo(() => {
    const current = view()
    if (!current) return []
    return conversationViewToMessages(current).slice(-30).reverse()
  })

  const queuedCount = createMemo(() => {
    const current = view()
    if (!current) return 0
    return current.queue.steering.length + current.queue.followUp.length
  })

  return (
    <div>
      <div class="row">
        <h1>Live</h1>
        <span
          class={status() === 'connected' ? 'badge live' : 'badge'}
          role="status"
          aria-live="polite"
        >
          {STATUS_LABEL[status()]}
        </span>
      </div>
      <RemoteComposer
        controlEnabled={props.controlEnabled}
        hasActiveSession={props.hasActiveSession}
        onUnauthenticated={props.onUnauthenticated}
      />
      <Show
        when={view()}
        fallback={
          <>
            <Show when={events().length === 0}>
              <p class="muted">Waiting for agent activity…</p>
            </Show>
            <For each={events()}>
              {(event) => (
                <div class="event">
                  <span class="type">{event.type}</span> {event.summary}
                  <Show when={event.detail}>
                    <div class="toolargs">{event.detail}</div>
                  </Show>
                </div>
              )}
            </For>
          </>
        }
      >
        {(current) => (
          <>
            <div class="row">
              <span class="muted">
                {current().sessionName ?? `Session #${current().conversationId}`}
              </span>
              <span class={current().status === 'running' ? 'badge live' : 'badge'}>
                {current().status}
              </span>
            </div>
            <Show when={queuedCount() > 0}>
              <p class="muted">Queued messages: {queuedCount()}</p>
            </Show>
            <Show when={durableMessages().length === 0}>
              <p class="muted">Waiting for agent activity…</p>
            </Show>
            <For each={durableMessages()}>
              {(message) => {
                const preview = renderMessagePreview(message)
                return (
                  <div class="event">
                    <span class="type">{preview.label}</span>
                    <Show when={preview.text}>
                      <div>{preview.text}</div>
                    </Show>
                    <For each={preview.tools}>
                      {(tool) => (
                        <div class="toolargs">
                          {tool.status === 'running' ? '→' : tool.status === 'error' ? '✕' : '✓'}{' '}
                          {tool.name}
                          <Show when={tool.preview}>
                            <div>{tool.preview}</div>
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                )
              }}
            </For>
          </>
        )}
      </Show>
    </div>
  )
}
