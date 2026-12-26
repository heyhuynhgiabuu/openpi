import { ExternalLink, Plus, RefreshCw, Trash2 } from '@/lib/icons'
import { createSignal, createTrackedEffect, For, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { DevPreviewListResult } from '../../lib/ipc/devPreview'

export interface MobileLivePreviewsProps {
  readonly cwd: string
}

export function MobileLivePreviews(props: MobileLivePreviewsProps) {
  const [state, setState] = createSignal<DevPreviewListResult | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [slug, setSlug] = createSignal('')
  const [port, setPort] = createSignal('')
  const [label, setLabel] = createSignal('')

  const canMutate = () => runtimeCapabilities().controlEnabled && Boolean(window.openpi?.devPreview)

  const load = async () => {
    const api = window.openpi?.devPreview
    if (!api) return
    setLoading(true)
    setError(null)
    try {
      setState(await api.list())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load live dev previews.')
    } finally {
      setLoading(false)
    }
  }

  createTrackedEffect(() => {
    void props.cwd
    void load()
  })

  const handleRegister = async (e: SubmitEvent) => {
    e.preventDefault()
    const api = window.openpi?.devPreview
    if (!api) return
    const parsedPort = Number(port().trim())
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setError('Enter a dev server port between 1024 and 65535.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.register({
        slug: slug().trim().toLowerCase(),
        port: parsedPort,
        label: label().trim() || undefined,
        cwd: props.cwd || undefined,
      })
      setSlug('')
      setPort('')
      setLabel('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register live dev preview.')
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (targetSlug: string) => {
    const api = window.openpi?.devPreview
    if (!api) return
    setBusy(true)
    setError(null)
    try {
      await api.remove(targetSlug)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove live dev preview.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="mobile-preview-live-pane" data-testid="mobile-live-previews">
      <div class="mobile-chip-strip">
        <button
          type="button"
          class="mobile-filter-btn"
          disabled={loading()}
          onClick={() => void load()}
        >
          <RefreshCw size={12} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      <Show when={error()}>{(msg) => <div class="mobile-error-banner">{msg()}</div>}</Show>

      <Show when={state() && !state()?.enabled}>
        <p class="mobile-empty-note">
          Separate-origin live dev preview is not configured on this daemon yet. Set{' '}
          <code>previewPort</code>, <code>previewBaseDomain</code>, and{' '}
          <code>previewCfAccessAud</code> in <code>daemon.json</code>.
        </p>
      </Show>

      <Show when={canMutate()}>
        <form class="mobile-live-preview-form" onSubmit={(e) => void handleRegister(e)}>
          <input
            type="text"
            aria-label="Preview slug"
            placeholder="slug (e.g. web)"
            value={slug()}
            disabled={busy()}
            onInput={(e) => setSlug(e.currentTarget.value)}
            required
          />
          <input
            type="number"
            aria-label="Dev server port"
            placeholder="port (e.g. 5173)"
            min={1024}
            max={65535}
            value={port()}
            disabled={busy()}
            onInput={(e) => setPort(e.currentTarget.value)}
            required
          />
          <input
            type="text"
            aria-label="Preview label"
            placeholder="label (optional)"
            maxlength={64}
            value={label()}
            disabled={busy()}
            onInput={(e) => setLabel(e.currentTarget.value)}
          />
          <button type="submit" class="mobile-filter-btn is-active" disabled={busy()}>
            <Plus size={12} aria-hidden="true" />
            <span>Register</span>
          </button>
        </form>
      </Show>

      <Show
        when={(state()?.items.length ?? 0) > 0}
        fallback={
          <p class="mobile-empty-note">
            No live dev servers registered yet. Register a local port (e.g. 3000 or 5173) to open it
            on its own isolated preview origin.
          </p>
        }
      >
        <div class="mobile-live-preview-list">
          <For each={state()?.items ?? []}>
            {(item) => (
              <div class="mobile-live-preview-row">
                <div class="mobile-live-preview-meta">
                  <strong>{item.label}</strong>
                  <span>
                    p-{item.slug} · :{item.port}
                  </span>
                </div>
                <div class="mobile-live-preview-actions">
                  <Show when={item.url}>
                    {(href) => (
                      <a
                        class="mobile-filter-btn is-active"
                        href={href()}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>Open</span>
                      </a>
                    )}
                  </Show>
                  <Show when={canMutate()}>
                    <button
                      type="button"
                      class="mobile-filter-btn"
                      aria-label={`Remove ${item.slug}`}
                      disabled={busy()}
                      onClick={() => void handleRemove(item.slug)}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
