import { RotateCcw, Shield } from '@/lib/icons'
import { createSignal, createTrackedEffect, onCleanup, Show } from 'solid-js'
import {
  ARTIFACT_INIT_MESSAGE,
  ARTIFACT_STATE_MESSAGE,
  createArtifactBridgeNonce,
  parseArtifactBridgeMessage,
} from '../lib/artifactBridge'
import type { SandboxedArtifactDetail } from '../lib/ipc/sandboxedArtifacts'

export interface ArtifactPreviewProps {
  artifactId: string
  onClose?: () => void
}

const STATE_SAVE_DEBOUNCE_MS = 250

export function ArtifactPreview(props: ArtifactPreviewProps) {
  const [detail, setDetail] = createSignal<SandboxedArtifactDetail | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [reloadTick, setReloadTick] = createSignal(0)
  const [saveError, setSaveError] = createSignal<string | null>(null)

  let iframeRef: HTMLIFrameElement | undefined
  let activeNonce = ''
  let currentState: unknown = {}
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const clearSaveTimer = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }
  }

  const postToFrame = (type: string, state: unknown) => {
    const win = iframeRef?.contentWindow
    if (!win || !activeNonce) return
    // Opaque-origin sandboxed iframe (`sandbox="allow-scripts"`) reports origin `'null'`,
    // so targetOrigin `'*'` is required while sender identity is bound via source+origin+nonce.
    win.postMessage({ type, nonce: activeNonce, state }, '*')
  }

  const schedulePersist = (id: string, nextState: unknown) => {
    clearSaveTimer()
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      const save = window.openpi?.setSandboxedArtifactState
      if (!save) return
      void save(id, nextState)
        .then(() => {
          if (!disposed) setSaveError(null)
        })
        .catch((err: unknown) => {
          if (!disposed) {
            setSaveError(err instanceof Error ? err.message : 'Failed to save artifact state.')
          }
        })
    }, STATE_SAVE_DEBOUNCE_MS)
  }

  createTrackedEffect(() => {
    const id = props.artifactId
    void reloadTick()
    let cancelled = false
    setError(null)
    setSaveError(null)
    activeNonce = ''
    const load = window.openpi?.getSandboxedArtifact
    if (!load) {
      setError('Artifact bridge is unavailable.')
      return
    }
    void load(id)
      .then((loaded) => {
        if (disposed || cancelled) return
        currentState = loaded.state ?? {}
        activeNonce = createArtifactBridgeNonce()
        setDetail(loaded)
      })
      .catch((err: unknown) => {
        if (disposed || cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to load artifact.')
      })

    const onMessage = (event: MessageEvent) => {
      const current = detail()
      if (!current || !activeNonce) return
      const validated = parseArtifactBridgeMessage(
        event,
        iframeRef?.contentWindow ?? null,
        activeNonce
      )
      if (!validated) return
      if (validated.kind === 'getState') {
        postToFrame(ARTIFACT_STATE_MESSAGE, currentState)
        return
      }
      currentState = validated.state
      schedulePersist(current.id, validated.state)
    }
    window.addEventListener('message', onMessage)
    return () => {
      cancelled = true
      clearSaveTimer()
      window.removeEventListener('message', onMessage)
    }
  })

  onCleanup(() => {
    disposed = true
    clearSaveTimer()
  })

  return (
    <div class="fv-html-wrap">
      <div class="fv-html-bar">
        <span class="fv-html-bar-status">
          <Shield size={12} strokeWidth={1.8} />
          <span>
            {detail() ? `${detail()?.title} (v${detail()?.version})` : 'Sandboxed artifact'} ·
            Network blocked
          </span>
        </span>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="fv-html-reload-btn"
            aria-label="Reload artifact"
            onClick={() => setReloadTick((v) => v + 1)}
          >
            <RotateCcw size={12} strokeWidth={1.8} />
            <span>Reload</span>
          </button>
          <Show when={props.onClose}>
            {(close) => (
              <button
                type="button"
                class="fv-html-reload-btn"
                aria-label="Close artifact preview"
                onClick={() => close()()}
              >
                Close
              </button>
            )}
          </Show>
        </div>
      </div>

      <Show when={error()}>
        {(msg) => <div class="fv-state-msg fv-state-msg--error">{msg()}</div>}
      </Show>
      <Show when={saveError()}>
        {(msg) => <div class="fv-state-msg fv-state-msg--error">{msg()}</div>}
      </Show>

      <Show when={!error() && detail()}>
        {(loaded) => (
          <iframe
            ref={iframeRef}
            class="fv-html-iframe"
            sandbox="allow-scripts"
            src={`${loaded().url}?v=${loaded().version}&r=${reloadTick()}`}
            title={`Artifact: ${loaded().title}`}
            onLoad={() => postToFrame(ARTIFACT_INIT_MESSAGE, currentState)}
          />
        )}
      </Show>
    </div>
  )
}
