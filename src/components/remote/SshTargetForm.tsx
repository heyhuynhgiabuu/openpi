import { createSignal } from 'solid-js'
import type { RemoteTargetSummary, SaveRemoteTargetRequest } from '../../lib/ipc'

interface SshTargetFormProps {
  initial?: RemoteTargetSummary | null
  busy: boolean
  onSave: (input: SaveRemoteTargetRequest) => Promise<void>
  onCancel: () => void
}

export function SshTargetForm(props: SshTargetFormProps) {
  const [label, setLabel] = createSignal(props.initial?.label ?? '')
  const [host, setHost] = createSignal(props.initial?.host ?? '')
  const [user, setUser] = createSignal(props.initial?.user ?? '')
  const [port, setPort] = createSignal(props.initial?.port ? String(props.initial.port) : '')
  const [identityFile, setIdentityFile] = createSignal(props.initial?.identityFile ?? '')
  const [configFile, setConfigFile] = createSignal(props.initial?.configFile ?? '')
  const [loginShell, setLoginShell] = createSignal(props.initial?.loginShell ?? false)
  const [formError, setFormError] = createSignal<string | null>(null)

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault()
    const trimmedHost = host().trim()
    if (!trimmedHost) {
      setFormError('Host or ~/.ssh/config alias is required.')
      return
    }
    const rawPort = port().trim()
    let parsedPort: number | null = null
    if (rawPort) {
      const n = Number(rawPort)
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        setFormError('Port must be an integer between 1 and 65535.')
        return
      }
      parsedPort = n
    }
    setFormError(null)
    await props.onSave({
      id: props.initial?.id,
      label: label().trim() || trimmedHost,
      host: trimmedHost,
      user: user().trim() || null,
      port: parsedPort,
      identityFile: identityFile().trim() || null,
      configFile: configFile().trim() || null,
      loginShell: loginShell(),
    })
  }

  return (
    <form class="flex flex-col gap-3" onSubmit={(e) => void handleSubmit(e)}>
      <div class="grid grid-cols-2 gap-2.5">
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">Display name</span>
          <input
            type="text"
            class="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-sm"
            placeholder="devbox"
            value={label()}
            onInput={(e) => setLabel(e.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">Host or SSH config alias *</span>
          <input
            type="text"
            class="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-sm"
            placeholder="dev.example.com"
            value={host()}
            onInput={(e) => setHost(e.currentTarget.value)}
            required
          />
        </label>
      </div>

      <div class="grid grid-cols-2 gap-2.5">
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">User (optional)</span>
          <input
            type="text"
            class="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-sm"
            placeholder="ubuntu"
            value={user()}
            onInput={(e) => setUser(e.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">Port (optional)</span>
          <input
            type="text"
            inputmode="numeric"
            class="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-sm"
            placeholder="22"
            value={port()}
            onInput={(e) => setPort(e.currentTarget.value)}
          />
        </label>
      </div>

      <div class="grid grid-cols-2 gap-2.5">
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">Identity file (optional)</span>
          <input
            type="text"
            class="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-sm"
            placeholder="~/.ssh/id_ed25519"
            value={identityFile()}
            onInput={(e) => setIdentityFile(e.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">SSH config file (optional)</span>
          <input
            type="text"
            class="rounded border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-sm"
            placeholder="~/.ssh/config"
            value={configFile()}
            onInput={(e) => setConfigFile(e.currentTarget.value)}
          />
        </label>
      </div>

      <label class="flex items-center gap-2 text-xs opacity-80">
        <input
          type="checkbox"
          checked={loginShell()}
          onChange={(e) => setLoginShell(e.currentTarget.checked)}
        />
        <span>Launch remote daemon through login shell ($SHELL -l)</span>
      </label>

      {formError() ? <p class="text-xs text-red-400">{formError()}</p> : null}

      <div class="flex justify-end gap-2 pt-1">
        <button
          type="button"
          class="rounded border border-[var(--border)] px-3 py-1.5 text-xs"
          onClick={props.onCancel}
          disabled={props.busy}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white"
          disabled={props.busy}
        >
          {props.initial ? 'Save target' : 'Add target'}
        </button>
      </div>
    </form>
  )
}
