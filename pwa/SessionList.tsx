/**
 * pwa/SessionList — the read-only session index, grouped by workspace.
 */
import { createSignal, For, onSettled, Show } from 'solid-js'
import { ApiError, api, parseDurableConversationId, type RemoteSessionItem } from './api'
import { NewSessionForm } from './NewSessionForm'

interface SessionListProps {
  multiSession?: boolean
  controlEnabled?: boolean
  selectedConversationId?: number | null
  onSelectConversation?: (conversationId: number) => void
  onUnauthenticated?: () => void
}

export function SessionList(props: SessionListProps) {
  const [sessions, setSessions] = createSignal<RemoteSessionItem[]>([])
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal(false)
  let reqId = 0

  const refetch = async (): Promise<void> => {
    const id = ++reqId
    setLoading(true)
    setError(false)
    try {
      const result = await api.sessionList()
      if (id !== reqId) return
      setSessions(result.sessions)
    } catch (err) {
      if (id !== reqId) return
      if (err instanceof ApiError && err.status === 401) {
        props.onUnauthenticated?.()
        return
      }
      setError(true)
    } finally {
      if (id === reqId) setLoading(false)
    }
  }

  onSettled(() => {
    void refetch()
    return () => {
      reqId += 1
    }
  })

  const grouped = (): Array<[string, RemoteSessionItem[]]> => {
    const byWorkspace = new Map<string, RemoteSessionItem[]>()
    for (const session of sessions()) {
      const list = byWorkspace.get(session.workspacePath) ?? []
      list.push(session)
      byWorkspace.set(session.workspacePath, list)
    }
    return [...byWorkspace.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }

  return (
    <div>
      <div class="row">
        <h1>Sessions</h1>
        <button class="secondary" onClick={() => void refetch()}>
          Refresh
        </button>
      </div>
      <Show when={props.multiSession && props.controlEnabled}>
        <NewSessionForm
          onCreated={(conversationId) => {
            void refetch()
            props.onSelectConversation?.(conversationId)
          }}
          onUnauthenticated={() => props.onUnauthenticated?.()}
        />
      </Show>
      <Show when={!loading() && error()}>
        <p class="error">Could not load sessions.</p>
      </Show>
      <For each={grouped()}>
        {([workspace, items]) => (
          <div>
            <h2>{workspace.split('/').pop() || workspace}</h2>
            <For each={items}>
              {(session) => {
                const convId = parseDurableConversationId(session.path)
                const renderCardContent = () => (
                  <>
                    <div class="row">
                      <strong>{session.title}</strong>
                      <span class="badge">{session.lastModel || 'unknown model'}</span>
                    </div>
                    <div class="muted">
                      {new Date(session.updatedAt).toLocaleString()}
                      {session.cost > 0 ? ` · $${session.cost.toFixed(3)}` : ''}
                    </div>
                  </>
                )
                return (
                  <Show
                    when={props.multiSession && convId !== null}
                    fallback={<div class="card">{renderCardContent()}</div>}
                  >
                    <button
                      type="button"
                      class={
                        props.selectedConversationId === convId
                          ? 'card session-card selected'
                          : 'card session-card'
                      }
                      onClick={() => {
                        if (convId !== null) props.onSelectConversation?.(convId)
                      }}
                    >
                      {renderCardContent()}
                    </button>
                  </Show>
                )
              }}
            </For>
          </div>
        )}
      </For>
      <Show when={sessions().length === 0 && !loading()}>
        <p class="muted">No sessions yet.</p>
      </Show>
    </div>
  )
}
