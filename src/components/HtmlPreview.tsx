import { RotateCcw, Shield } from '@/lib/icons'
import { createSignal, createTrackedEffect, onCleanup, Show } from 'solid-js'

const SPLIT_DEBOUNCE_MS = 300

export interface HtmlPreviewProps {
  html: string
  filename: string
  debounced?: boolean
}

export function HtmlPreview(props: HtmlPreviewProps) {
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [reloadTick, setReloadTick] = createSignal(0)

  let activeToken: string | undefined
  let lastFilename: string | undefined
  let lastReloadTick = 0
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let requestSeq = 0

  const disposeSlot = (token: string | undefined): void => {
    if (!token) return
    void window.openpi?.disposeHtmlPreview?.(token).catch(() => {})
  }

  onCleanup(() => {
    disposed = true
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    const token = activeToken
    activeToken = undefined
    disposeSlot(token)
  })

  createTrackedEffect(() => {
    const html = props.html
    const filename = props.filename
    const shouldDebounce = Boolean(props.debounced)
    const tick = reloadTick()

    const immediate =
      !shouldDebounce ||
      activeToken === undefined ||
      lastFilename !== filename ||
      lastReloadTick !== tick
    lastFilename = filename
    lastReloadTick = tick

    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }

    const seq = ++requestSeq
    const publish = () => {
      const api = window.openpi?.setHtmlPreview
      if (!api) {
        setError('HTML preview bridge is unavailable.')
        return
      }
      const prev = activeToken
      void api(html, prev)
        .then((result) => {
          if (disposed || seq !== requestSeq) {
            disposeSlot(result.token)
            return
          }
          activeToken = result.token
          setError(null)
          setPreviewUrl(result.url)
        })
        .catch((err: unknown) => {
          if (disposed || seq !== requestSeq) return
          const msg = err instanceof Error ? err.message : 'Failed to load HTML preview.'
          setError(msg)
        })
    }

    if (immediate) {
      publish()
    } else {
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined
        publish()
      }, SPLIT_DEBOUNCE_MS)
    }

    return () => {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer)
        debounceTimer = undefined
      }
    }
  })

  return (
    <div class="fv-html-wrap">
      <div class="fv-html-bar">
        <span class="fv-html-bar-status">
          <Shield size={12} strokeWidth={1.8} />
          <span>Sandboxed preview · Network blocked</span>
        </span>
        <button
          type="button"
          class="fv-html-reload-btn"
          title="Reload sandboxed HTML preview"
          aria-label="Reload HTML preview"
          onClick={() => setReloadTick((v) => v + 1)}
        >
          <RotateCcw size={12} strokeWidth={1.8} />
          <span>Reload</span>
        </button>
      </div>

      <Show when={error()}>
        {(msg) => <div class="fv-state-msg fv-state-msg--error">{msg()}</div>}
      </Show>

      <Show when={!error() && previewUrl()}>
        {(url) => (
          <iframe
            class="fv-html-iframe"
            sandbox="allow-scripts"
            src={url()}
            title={`HTML preview: ${props.filename}`}
          />
        )}
      </Show>
    </div>
  )
}
