/**
 * pwa/NewSessionForm — creates a durable daemon conversation in an allowed workspace.
 */
import { For, Show, createSignal, onSettled } from 'solid-js'
import {
  ApiError,
  api,
  decodeModelKey,
  encodeModelKey,
  type RemoteModelInfo,
  type RemoteWorkspaceItem,
} from './api'

interface NewSessionFormProps {
  onCreated: (conversationId: number) => void
  onUnauthenticated: () => void
}

function describeCreateError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429 || err.code === 'rate_limited') {
      return 'Too many sessions created recently. Wait a minute and try again.'
    }
    if (err.code === 'workspace_not_allowed') return 'Selected workspace is not registered.'
    if (err.code === 'no_model_available') return 'No model credentials configured on the daemon.'
    if (err.code === 'remote_control_disabled') {
      return 'Remote control is disabled. Restart with --control-enabled.'
    }
  }
  return err instanceof Error ? err.message : 'Could not create session.'
}

export function NewSessionForm(props: NewSessionFormProps) {
  const [workspaces, setWorkspaces] = createSignal<RemoteWorkspaceItem[]>([])
  const [models, setModels] = createSignal<RemoteModelInfo[]>([])
  const [cwd, setCwd] = createSignal('')
  const [modelKey, setModelKey] = createSignal('')
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  let disposed = false

  onSettled(() => {
    disposed = false
    void Promise.all([api.workspaces(), api.models()])
      .then(([wsResult, modelResult]) => {
        if (disposed) return
        setWorkspaces(wsResult.workspaces)
        setModels(modelResult.models)
        if (wsResult.workspaces.length > 0 && !cwd()) {
          setCwd(wsResult.workspaces[0].path)
        }
      })
      .catch((err: unknown) => {
        if (disposed) return
        if (err instanceof ApiError && err.status === 401) {
          props.onUnauthenticated()
          return
        }
        setError(err instanceof Error ? err.message : 'Could not load workspaces or models.')
      })
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    return () => {
      disposed = true
    }
  })

  const submit = async (event: Event): Promise<void> => {
    event.preventDefault()
    const selectedCwd = cwd()
    if (!selectedCwd || busy()) return
    setBusy(true)
    setError('')
    try {
      const model = modelKey() ? decodeModelKey(modelKey()) : null
      const created = await api.createConversation(
        model ? { cwd: selectedCwd, model } : { cwd: selectedCwd }
      )
      if (disposed) return
      props.onCreated(created.conversationId)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        props.onUnauthenticated()
        return
      }
      if (disposed) return
      setError(describeCreateError(err))
    } finally {
      if (!disposed) setBusy(false)
    }
  }

  return (
    <form class="card new-session-form" onSubmit={(event) => void submit(event)}>
      <Show when={!loading()} fallback={<p class="muted">Loading workspaces…</p>}>
        <Show
          when={workspaces().length > 0}
          fallback={
            <p class="muted">
              No workspaces registered yet. Start the daemon with{' '}
              <code>--workspace &lt;path&gt;</code> or run{' '}
              <code>openpi-daemon workspace add &lt;path&gt;</code>.
            </p>
          }
        >
          <label class="form-field">
            <span class="muted">Workspace</span>
            <select value={cwd()} disabled={busy()} onChange={(e) => setCwd(e.currentTarget.value)}>
              <For each={workspaces()}>
                {(ws) => (
                  <option value={ws.path}>
                    {ws.displayName} ({ws.path})
                  </option>
                )}
              </For>
            </select>
          </label>
          <label class="form-field">
            <span class="muted">Model (optional)</span>
            <select
              value={modelKey()}
              disabled={busy()}
              onChange={(e) => setModelKey(e.currentTarget.value)}
            >
              <option value="">Default model</option>
              <For each={models()}>
                {(model) => (
                  <option value={encodeModelKey(model.provider, model.id)}>
                    {model.provider} · {model.name}
                  </option>
                )}
              </For>
            </select>
          </label>
          <div class="row">
            <button type="submit" disabled={busy() || !cwd()}>
              {busy() ? 'Creating…' : '+ New session'}
            </button>
          </div>
        </Show>
      </Show>
      <Show when={error()}>
        <p class="error">{error()}</p>
      </Show>
    </form>
  )
}
