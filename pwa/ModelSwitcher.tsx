/**
 * pwa/ModelSwitcher — switches the active model for a single daemon conversation.
 */
import { For, Show, createMemo, createSignal, createTrackedEffect, onSettled } from 'solid-js'
import { ApiError, api, decodeModelKey, encodeModelKey, type RemoteModelInfo } from './api'

interface ModelSwitcherProps {
  conversationId: number
  currentModel: { provider: string; modelId: string } | null
  disabled?: boolean
  onUnauthenticated: () => void
}

export function ModelSwitcher(props: ModelSwitcherProps) {
  const [models, setModels] = createSignal<RemoteModelInfo[]>([])
  const [busy, setBusy] = createSignal(false)
  const [feedback, setFeedback] = createSignal<{ kind: 'ok' | 'err'; text: string } | null>(null)
  let selectRef: HTMLSelectElement | undefined
  let requestSeq = 0

  onSettled(() => {
    let disposed = false
    void api
      .models()
      .then((result) => {
        if (!disposed) setModels(result.models)
      })
      .catch((err: unknown) => {
        if (disposed) return
        if (err instanceof ApiError && err.status === 401) {
          props.onUnauthenticated()
          return
        }
        setFeedback({ kind: 'err', text: 'Could not load models.' })
      })
    return () => {
      disposed = true
    }
  })

  // Clear pending status/error when switching conversations so stale feedback never leaks across tabs.
  createTrackedEffect(() => {
    void props.conversationId
    requestSeq += 1
    setBusy(false)
    setFeedback(null)
  })

  const currentKey = createMemo(() => {
    const current = props.currentModel
    return current ? encodeModelKey(current.provider, current.modelId) : ''
  })

  const hasCurrentInCatalog = createMemo(() => {
    const key = currentKey()
    if (!key) return true
    return models().some((model) => encodeModelKey(model.provider, model.id) === key)
  })

  // SolidJS does not re-apply <select value> when options are swapped after catalog load.
  createTrackedEffect(() => {
    const key = currentKey()
    void models()
    if (selectRef && selectRef.value !== key) selectRef.value = key
  })

  const handleChange = async (rawValue: string): Promise<void> => {
    const decoded = decodeModelKey(rawValue)
    if (!decoded || rawValue === currentKey()) return
    const targetConversationId = props.conversationId
    const seq = ++requestSeq
    setBusy(true)
    setFeedback(null)
    try {
      const updated = await api.setConversationModel(targetConversationId, decoded)
      if (seq !== requestSeq || props.conversationId !== targetConversationId) return
      setFeedback({
        kind: 'ok',
        text: `Switched to ${updated.model.provider}/${updated.model.modelId}`,
      })
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        props.onUnauthenticated()
        return
      }
      if (seq !== requestSeq || props.conversationId !== targetConversationId) return
      if (selectRef) selectRef.value = currentKey()
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Model switch failed.',
      })
    } finally {
      if (seq === requestSeq && props.conversationId === targetConversationId) {
        setBusy(false)
      }
    }
  }

  return (
    <div class="model-switcher">
      <label class="form-field">
        <span class="muted">Model</span>
        <select
          ref={selectRef}
          aria-label="Conversation model"
          value={currentKey()}
          disabled={props.disabled || busy()}
          onChange={(e) => void handleChange(e.currentTarget.value)}
        >
          <Show when={!currentKey()}>
            <option value="">Unknown model</option>
          </Show>
          <Show when={!hasCurrentInCatalog() ? props.currentModel : null}>
            {(current) => (
              <option value={currentKey()} selected={true}>
                {current().provider} · {current().modelId}
              </option>
            )}
          </Show>
          <For each={models()}>
            {(model) => {
              const optionValue = encodeModelKey(model.provider, model.id)
              return (
                <option value={optionValue} selected={optionValue === currentKey()}>
                  {model.provider} · {model.name}
                </option>
              )
            }}
          </For>
        </select>
      </label>
      <Show when={feedback()}>
        {(item) => <p class={item().kind === 'err' ? 'error' : 'muted'}>{item().text}</p>}
      </Show>
    </div>
  )
}
