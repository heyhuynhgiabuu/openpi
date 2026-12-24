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
  const [frameToken, setFrameToken] = createSignal(0)
  const [saveError, setSaveError] = createSignal<string | null>(null)

  let iframeRef: HTMLIFrameElement | undefined
  let activeNonce = ''
  let didInit = false
  let currentState: unknown = {}
  let pendingSave: { id: string; state: unknown } | null = null
  const unsavedById = new Map<string, unknown>()
  const latestSeqById = new Map<string, number>()
  const activeSaveCountById = new Map<string, number>()
  let inFlightSave: Promise<void> = Promise.resolve()
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const clearSaveTimer = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }
  }

  const persistState = (id: string, nextState: unknown): Promise<void> => {
    const save = window.openpi?.setSandboxedArtifactState
    if (!save) return inFlightSave
    const seq = (latestSeqById.get(id) ?? 0) + 1
    latestSeqById.set(id, seq)
    activeSaveCountById.set(id, (activeSaveCountById.get(id) ?? 0) + 1)
    const next = inFlightSave.then(() =>
      Promise.resolve()
        .then(() => save(id, nextState))
        .then(() => {
          if (latestSeqById.get(id) === seq) {
            unsavedById.delete(id)
            if (!disposed && props.artifactId === id) setSaveError(null)
          }
        })
        .catch((err: unknown) => {
          if (latestSeqById.get(id) === seq) {
            unsavedById.set(id, nextState)
            if (!disposed && props.artifactId === id) {
              setSaveError(err instanceof Error ? err.message : 'Failed to save artifact state.')
            }
          }
        })
        .finally(() => {
          const left = (activeSaveCountById.get(id) ?? 1) - 1
          if (left <= 0) activeSaveCountById.delete(id)
          else activeSaveCountById.set(id, left)
        })
    )
    inFlightSave = next
    return next
  }

  const flushPendingSave = (): Promise<void> => {
    clearSaveTimer()
    const pending = pendingSave
    pendingSave = null
    if (!pending) return inFlightSave
    return persistState(pending.id, pending.state)
  }

  const flushOrRetrySave = (id: string): Promise<void> => {
    if (pendingSave) return flushPendingSave()
    if ((activeSaveCountById.get(id) ?? 0) === 0 && unsavedById.has(id)) {
      return persistState(id, unsavedById.get(id))
    }
    return inFlightSave
  }

  const postToFrame = (type: string, state: unknown) => {
    const win = iframeRef?.contentWindow
    if (!win || !activeNonce) return
    // Opaque-origin sandboxed iframe (`sandbox="allow-scripts"`) reports origin `'null'`,
    // so targetOrigin `'*'` is required while sender identity is bound via source+origin+nonce.
    win.postMessage({ type, nonce: activeNonce, state }, '*')
  }

  const schedulePersist = (id: string, nextState: unknown) => {
    pendingSave = { id, state: nextState }
    clearSaveTimer()
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      const pending = pendingSave
      pendingSave = null
      if (pending) void persistState(pending.id, pending.state)
    }, STATE_SAVE_DEBOUNCE_MS)
  }

  createTrackedEffect(() => {
    const id = props.artifactId
    void reloadTick()
    let cancelled = false
    setError(null)
    if (!unsavedById.has(id)) setSaveError(null)
    activeNonce = ''
    didInit = false
    const load = window.openpi?.getSandboxedArtifact
    if (!load) {
      setError('Artifact bridge is unavailable.')
      return
    }
    void flushOrRetrySave(id)
      .then(() => load(id))
      .then((loaded) => {
        if (disposed || cancelled) return
        if (unsavedById.has(id)) {
          currentState = unsavedById.get(id)
        } else {
          currentState = loaded.state === undefined ? {} : loaded.state
        }
        activeNonce = createArtifactBridgeNonce()
        didInit = false
        setDetail(loaded)
        setFrameToken((n) => n + 1)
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
      if (validated.type === 'getState') {
        postToFrame(ARTIFACT_STATE_MESSAGE, currentState)
        return
      }
      currentState = validated.state
      schedulePersist(current.id, validated.state)
    }
    window.addEventListener('message', onMessage)
    return () => {
      cancelled = true
      void flushPendingSave()
      window.removeEventListener('message', onMessage)
    }
  })

  onCleanup(() => {
    disposed = true
    void flushPendingSave()
  })

  return (
    <div class="fv-html-wrap">
      <div class="fv-html-bar">
        <span class="fv-html-bar-status">
          <Shield size={12} strokeWidth={1.8} />
          <span>
            {detail()
              ? `${detail()?.title} (v${detail()?.version}) · Sandboxed`
              : 'Sandboxed artifact'}{' '}
            · Fetch blocked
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
            src={`${loaded().url}?v=${loaded().version}&r=${frameToken()}`}
            title={`Artifact: ${loaded().title}`}
            onLoad={() => {
              if (didInit || !activeNonce) return
              didInit = true
              postToFrame(ARTIFACT_INIT_MESSAGE, currentState)
            }}
          />
        )}
      </Show>
    </div>
  )
}
