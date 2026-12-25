import { ExternalLink, Globe, Plus, Trash2 } from '@/lib/icons'
import { createSignal, createTrackedEffect, For, Show } from 'solid-js'
import { runtimeCapabilities } from '../lib/daemon/runtimeCapabilities'
import type { DevPreviewListResult } from '../lib/ipc/devPreview'

export interface DevPreviewPopoverProps {
  readonly workspacePath: string
}

export function DevPreviewPopover(props: DevPreviewPopoverProps) {
  const [open, setOpen] = createSignal(false)
  const [state, setState] = createSignal<DevPreviewListResult | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [slug, setSlug] = createSignal('')
  const [port, setPort] = createSignal('')
  let wrapRef: HTMLDivElement | undefined

  createTrackedEffect(() => {
    if (!open()) return
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef && event.target instanceof Node && !wrapRef.contains(event.target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  })

  const available = () => Boolean(window.openpi?.devPreview)
  const canMutate = () => runtimeCapabilities().controlEnabled && available()

  const refresh = async () => {
    const api = window.openpi?.devPreview
    if (!api) return
    setError(null)
    try {
      setState(await api.list())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load previews.')
    }
  }

  const toggle = () => {
    const next = !open()
    setOpen(next)
    if (next) void refresh()
  }

  const handleAdd = async (e: SubmitEvent) => {
    e.preventDefault()
    const api = window.openpi?.devPreview
    if (!api) return
    const parsedPort = Number(port().trim())
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setError('Port must be between 1024 and 65535.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.register({
        slug: slug().trim().toLowerCase(),
        port: parsedPort,
        cwd: props.workspacePath || undefined,
      })
      setSlug('')
      setPort('')
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register preview.')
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
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove preview.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Show when={available()}>
      <div class="dev-preview-popover-wrap" ref={wrapRef}>
        <button
          type="button"
          class="session-subheader-icon-btn"
          aria-label="Live Dev Previews"
          aria-expanded={open() ? 'true' : 'false'}
          title="Live Dev Previews (separate origin)"
          onClick={toggle}
        >
          <Globe size={15} aria-hidden="true" />
        </button>
        <Show when={open()}>
          <div class="dev-preview-popover" role="region" aria-label="Live Dev Previews">
            <div class="dev-preview-popover-head">
              <strong>Live Dev Previews</strong>
              <button type="button" class="button-ghost" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
            <Show when={error()}>{(msg) => <div class="dev-preview-error">{msg()}</div>}</Show>
            <Show when={state() && !state()?.enabled}>
              <p class="dev-preview-hint">
                Configure <code>previewPort</code>, <code>previewBaseDomain</code>, and{' '}
                <code>previewCfAccessAud</code> in <code>daemon.json</code> to enable remote links.
              </p>
            </Show>
            <For each={state()?.items ?? []}>
              {(item) => (
                <div class="dev-preview-row">
                  <span>
                    <strong>{item.label}</strong> (:{item.port})
                  </span>
                  <div class="dev-preview-row-actions">
                    <Show when={item.url}>
                      {(href) => (
                        <a href={href()} target="_blank" rel="noopener noreferrer">
                          <ExternalLink size={13} aria-hidden="true" />
                          <span>Open</span>
                        </a>
                      )}
                    </Show>
                    <Show when={canMutate()}>
                      <button
                        type="button"
                        aria-label={`Remove ${item.slug}`}
                        disabled={busy()}
                        onClick={() => void handleRemove(item.slug)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </Show>
                  </div>
                </div>
              )}
            </For>
            <Show when={canMutate()}>
              <form class="dev-preview-form" onSubmit={(e) => void handleAdd(e)}>
                <input
                  type="text"
                  aria-label="Preview slug"
                  placeholder="slug"
                  value={slug()}
                  disabled={busy()}
                  onInput={(e) => setSlug(e.currentTarget.value)}
                  required
                />
                <input
                  type="number"
                  aria-label="Preview port"
                  placeholder="port"
                  min={1024}
                  max={65535}
                  value={port()}
                  disabled={busy()}
                  onInput={(e) => setPort(e.currentTarget.value)}
                  required
                />
                <button type="submit" disabled={busy()}>
                  <Plus size={13} aria-hidden="true" />
                  <span>Add</span>
                </button>
              </form>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
