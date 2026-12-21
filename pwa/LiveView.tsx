/**
 * pwa/LiveView — live durable OpenPiConversationView stream over /api/events or
 * /api/conversations/:id/events (`view_patch`), with fallback to legacy SDK events.
 */
import { For, Show, createMemo, createSignal, createTrackedEffect } from 'solid-js'
import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'
import { createConversationViewClient } from '../src/lib/conversationViewClient'
import {
  conversationViewPatchSchema,
  type OpenPiConversationView,
} from '../src/lib/ipc/conversationView'
import { ModelSwitcher } from './ModelSwitcher'
import { RemoteComposer } from './RemoteComposer'
import {
  STATUS_LABEL,
  VISIBLE,
  renderMessagePreview,
  summarize,
  type LiveEvent,
} from './liveViewFormat'
import { openEventStream, type SseStatus } from './sse'

interface LiveViewProps {
  controlEnabled: boolean
  hasActiveSession: boolean
  multiSession?: boolean
  selectedConversationId?: number | null
  browserAvailable?: boolean
  onOpenSessions?: () => void
  onUnauthenticated: () => void
}

export function LiveView(props: LiveViewProps) {
  const [view, setView] = createSignal<OpenPiConversationView | null>(null)
  const [events, setEvents] = createSignal<LiveEvent[]>([])
  const [status, setStatus] = createSignal<SseStatus>('connecting')
  const [streamNotice, setStreamNotice] = createSignal('')
  let counter = 0

  createTrackedEffect(() => {
    const isMulti = Boolean(props.multiSession)
    const selectedId = props.selectedConversationId ?? null
    setView(null)
    setEvents([])
    setStreamNotice('')

    if (isMulti && selectedId === null) {
      setStatus('closed')
      return
    }

    const streamUrl = isMulti ? `/api/conversations/${selectedId}/events` : '/api/events'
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
          if (disposed) return
          if (frame.event === 'unauthorized') {
            props.onUnauthenticated()
            return
          }
          if (frame.event === 'not_found') {
            viewClient.reset()
            setView(null)
            setStreamNotice('This session is no longer available.')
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
          if (disposed) return
          if (nextStatus === 'reconnecting' || nextStatus === 'closed') {
            viewClient.reset()
            setView(null)
          }
          setStatus(nextStatus)
        },
        streamUrl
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

  const currentModel = createMemo(() => {
    const model = view()?.model
    if (!model) return null
    return { provider: model.provider, modelId: model.modelId }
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
      <Show when={props.browserAvailable === false}>
        <p>
          <span class="badge headless">Headless · browser tool unavailable</span>
        </p>
      </Show>
      <Show when={streamNotice()}>
        <p class="error">{streamNotice()}</p>
      </Show>
      <Show
        when={!(props.multiSession && props.selectedConversationId == null)}
        fallback={
          <div class="card">
            <p class="muted">Select an existing session or create a new one to start streaming.</p>
            <Show when={props.onOpenSessions}>
              <button type="button" onClick={() => props.onOpenSessions?.()}>
                Open Sessions
              </button>
            </Show>
          </div>
        }
      >
        <Show
          when={props.multiSession && props.controlEnabled && props.selectedConversationId != null}
        >
          <ModelSwitcher
            conversationId={props.selectedConversationId ?? 0}
            currentModel={currentModel()}
            disabled={status() === 'closed'}
            onUnauthenticated={props.onUnauthenticated}
          />
        </Show>
        <RemoteComposer
          controlEnabled={props.controlEnabled}
          hasActiveSession={props.hasActiveSession}
          multiSession={props.multiSession}
          selectedConversationId={props.selectedConversationId}
          disabled={Boolean(streamNotice())}
          onUnauthenticated={props.onUnauthenticated}
        />
        <Show
          when={view()}
          fallback={
            <>
              <Show when={events().length === 0 && !streamNotice()}>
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
      </Show>
    </div>
  )
}
