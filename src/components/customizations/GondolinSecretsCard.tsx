import { Plus, Shield, Trash2 } from '@/lib/icons'
import { createSignal, For, onSettled, Show } from 'solid-js'
import type { GondolinSecretMeta, GondolinStatus } from '../../lib/ipc/gondolin'

interface GondolinSecretsCardProps {
  disabled: boolean
  onError: (message: string) => void
}

export function GondolinSecretsCard(props: GondolinSecretsCardProps) {
  const [status, setStatus] = createSignal<GondolinStatus | null>(null)
  const [secrets, setSecrets] = createSignal<GondolinSecretMeta[]>([])
  const [name, setName] = createSignal('')
  const [hostsText, setHostsText] = createSignal('')
  const [value, setValue] = createSignal('')
  const [busy, setBusy] = createSignal(false)

  const refresh = () => {
    const api = window.openpi?.gondolin
    if (!api) return
    void Promise.all([api.getStatus(), api.listSecrets()])
      .then(([nextStatus, nextSecrets]) => {
        setStatus(nextStatus)
        setSecrets(nextSecrets)
      })
      .catch((err) => props.onError(err instanceof Error ? err.message : String(err)))
  }

  onSettled(() => refresh())

  const handleAdd = async (event: SubmitEvent) => {
    event.preventDefault()
    const api = window.openpi?.gondolin
    if (!api || props.disabled || busy()) return
    const hosts = hostsText()
      .split(/[\s,]+/)
      .map((h) => h.trim())
      .filter(Boolean)
    if (!name().trim() || hosts.length === 0 || !value()) return
    setBusy(true)
    try {
      await api.setSecret({ name: name().trim(), hosts, value: value() })
      setName('')
      setHostsText('')
      setValue('')
      refresh()
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (secretName: string) => {
    const api = window.openpi?.gondolin
    if (!api || props.disabled || busy()) return
    setBusy(true)
    try {
      await api.deleteSecret(secretName)
      refresh()
    } catch (err) {
      props.onError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const badgeText = () => {
    const s = status()
    if (!s) return 'Checking…'
    if (!s.supported) return 'Unavailable'
    const label = s.vmm === 'krun' ? 'libkrun' : 'QEMU'
    return s.assetsReady ? `${label} ready` : `${label} (image on first boot)`
  }

  return (
    <Show when={Boolean(window.openpi?.gondolin)}>
      <div class="osp-row" data-testid="gondolin-secrets-section">
        <div class="osp-row-left">
          <div class="osp-row-name">
            <Shield size={12} aria-hidden="true" /> Micro-VM (Gondolin)
          </div>
          <div class="osp-row-desc">
            {status()?.reason ??
              'Opt-in Linux micro-VM mounting only the workspace/worktree. Configured secrets appear to the guest as placeholders and are injected by the host only for exact allowed hosts.'}
          </div>

          <Show when={secrets().length > 0}>
            <ul class="osp-gondolin-secret-list" aria-label="Gondolin placeholder secrets">
              <For each={secrets()}>
                {(item) => (
                  <li class="osp-gondolin-secret-item">
                    <span>
                      <code>{item.name}</code> → {item.hosts.join(', ')}
                    </span>
                    <button
                      type="button"
                      class="osp-icon-btn"
                      disabled={props.disabled || busy()}
                      aria-label={`Delete secret ${item.name}`}
                      onClick={() => void handleDelete(item.name)}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>

          <form class="osp-gondolin-secret-form" onSubmit={(e) => void handleAdd(e)}>
            <input
              type="text"
              placeholder="ENV_NAME (e.g. GITHUB_TOKEN)"
              aria-label="Secret env name"
              disabled={props.disabled || busy()}
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
            />
            <input
              type="text"
              placeholder="Exact hosts (e.g. api.github.com)"
              aria-label="Allowed hosts"
              disabled={props.disabled || busy()}
              value={hostsText()}
              onInput={(e) => setHostsText(e.currentTarget.value)}
            />
            <input
              type="password"
              placeholder="Secret value (never shown again)"
              aria-label="Secret value"
              autocomplete="off"
              disabled={props.disabled || busy()}
              value={value()}
              onInput={(e) => setValue(e.currentTarget.value)}
            />
            <button
              type="submit"
              class="osp-btn-sm"
              disabled={
                props.disabled || busy() || !name().trim() || !hostsText().trim() || !value()
              }
            >
              <Plus size={12} aria-hidden="true" /> Add secret
            </button>
          </form>
        </div>
        <div class="osp-row-right">
          <span
            class={`osp-perm-sandbox-badge${status()?.supported ? ' is-active' : ' is-inactive'}`}
          >
            {badgeText()}
          </span>
        </div>
      </div>
    </Show>
  )
}
