import { createSignal, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { RemoteTargetSummary, SaveRemoteTargetRequest } from '../../lib/ipc'

interface SshTargetFormProps {
  initial?: RemoteTargetSummary | null
  busy: boolean
  /** One-line intro shown above the form (e.g. the empty-state lead). */
  lead?: string
  /** Hide the Cancel button when there is nothing to return to. */
  showCancel?: boolean
  onSave: (input: SaveRemoteTargetRequest) => Promise<void>
  onCancel: () => void
}

type FieldError = 'host' | 'port' | null

export function SshTargetForm(props: SshTargetFormProps) {
  const [label, setLabel] = createSignal(props.initial?.label ?? '')
  const [host, setHost] = createSignal(props.initial?.host ?? '')
  const [user, setUser] = createSignal(props.initial?.user ?? '')
  const [port, setPort] = createSignal(props.initial?.port ? String(props.initial.port) : '')
  const [identityFile, setIdentityFile] = createSignal(props.initial?.identityFile ?? '')
  const [configFile, setConfigFile] = createSignal(props.initial?.configFile ?? '')
  const [loginShell, setLoginShell] = createSignal(props.initial?.loginShell ?? false)
  const [formError, setFormError] = createSignal<string | null>(null)
  const [fieldError, setFieldError] = createSignal<FieldError>(null)

  const inputClass = (field: Exclude<FieldError, null>) =>
    `cp-form-input${fieldError() === field ? ' is-error' : ''}`

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault()
    const trimmedHost = host().trim()
    if (!trimmedHost) {
      setFieldError('host')
      setFormError('Host or ~/.ssh/config alias is required.')
      return
    }
    const rawPort = port().trim()
    let parsedPort: number | null = null
    if (rawPort) {
      const n = Number(rawPort)
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        setFieldError('port')
        setFormError('Port must be an integer between 1 and 65535.')
        return
      }
      parsedPort = n
    }
    setFieldError(null)
    setFormError(null)
    await props.onSave({
      id: props.initial?.id,
      label: label().trim() || trimmedHost,
      host: trimmedHost,
      user: user().trim() || null,
      port: parsedPort,
      identityFile: identityFile().trim() || null,
      // Web RPC forbids modifying custom SSH configFile; preserve any desktop-configured value.
      configFile: runtimeCapabilities().isWebMode
        ? (props.initial?.configFile ?? null)
        : configFile().trim() || null,
      loginShell: loginShell(),
    })
  }

  return (
    <form class="ssh-form" onSubmit={(e) => void handleSubmit(e)}>
      <Show when={props.lead}>{(getLead) => <p class="ssh-form-lead">{getLead()}</p>}</Show>
      <div class="ssh-form-grid">
        <label class="ssh-form-field">
          <span class="cp-form-label">Display name</span>
          <input
            type="text"
            class="cp-form-input"
            placeholder="devbox"
            value={label()}
            onInput={(e) => setLabel(e.currentTarget.value)}
          />
        </label>
        <label class="ssh-form-field">
          <span class="cp-form-label">
            Host or SSH config alias{' '}
            <span class="ssh-form-required" aria-hidden="true">
              *
            </span>
          </span>
          <input
            type="text"
            class={inputClass('host')}
            aria-invalid={fieldError() === 'host' ? 'true' : undefined}
            placeholder="dev.example.com"
            value={host()}
            onInput={(e) => setHost(e.currentTarget.value)}
            required
          />
        </label>
      </div>

      <div class="ssh-form-grid">
        <label class="ssh-form-field">
          <span class="cp-form-label">User</span>
          <input
            type="text"
            class="cp-form-input"
            placeholder="ubuntu"
            value={user()}
            onInput={(e) => setUser(e.currentTarget.value)}
          />
        </label>
        <label class="ssh-form-field">
          <span class="cp-form-label">Port</span>
          <input
            type="text"
            inputmode="numeric"
            class={inputClass('port')}
            aria-invalid={fieldError() === 'port' ? 'true' : undefined}
            placeholder="22"
            value={port()}
            onInput={(e) => setPort(e.currentTarget.value)}
          />
        </label>
      </div>

      <div class="ssh-form-grid">
        <label class="ssh-form-field">
          <span class="cp-form-label">Identity file</span>
          <input
            type="text"
            class="cp-form-input"
            placeholder="~/.ssh/id_ed25519"
            value={identityFile()}
            onInput={(e) => setIdentityFile(e.currentTarget.value)}
          />
        </label>
        <Show when={!runtimeCapabilities().isWebMode}>
          <label class="ssh-form-field">
            <span class="cp-form-label">SSH config file</span>
            <input
              type="text"
              class="cp-form-input"
              placeholder="~/.ssh/config"
              value={configFile()}
              onInput={(e) => setConfigFile(e.currentTarget.value)}
            />
          </label>
        </Show>
      </div>

      <label class="ssh-form-checkbox">
        <input
          type="checkbox"
          checked={loginShell()}
          onChange={(e) => setLoginShell(e.currentTarget.checked)}
        />
        <span>Launch remote daemon through login shell ($SHELL -l)</span>
      </label>

      <Show when={formError()}>{(msg) => <p class="cp-form-hint is-error">{msg()}</p>}</Show>

      <div class="ssh-form-actions">
        <Show when={props.showCancel ?? true}>
          <button type="button" class="ssh-btn" onClick={props.onCancel} disabled={props.busy}>
            Cancel
          </button>
        </Show>
        <button type="submit" class="ssh-btn-primary" disabled={props.busy}>
          {props.initial ? 'Save target' : 'Add target'}
        </button>
      </div>
    </form>
  )
}
