import { createSignal, onCleanup, onSettled } from 'solid-js'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../lib/extensionUiTypes'
import { extensionUiRequestSchema } from '../lib/extensionUiTypes'
import { asUiPromptEvent } from '../lib/sessionEvents'

function isDurableGateId(id: string): boolean {
  return id.startsWith('gate:')
}

export function useExtensionUiDialog() {
  // FIFO queue keyed by id so parallel parked tool gates never overwrite each other.
  const [queue, setQueue] = createSignal<ExtensionUiRequest[]>([])
  const request = (): ExtensionUiRequest | null => queue()[0] ?? null

  const removeById = (id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id))
  }

  const respond = (partial: Omit<ExtensionUiResponse, 'id'>) => {
    const current = request()
    if (!current) return
    const payload: ExtensionUiResponse = { id: current.id, ...partial }
    void window.openpi.resolveExtensionUi(payload)
    removeById(current.id)
  }

  const dismiss = () => respond({ cancelled: true })

  onSettled(() => {
    const unsubRequest = window.openpi.onExtensionUiRequest((raw) => {
      const parsed = extensionUiRequestSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn('[openpi] extension_ui_request parse failed', parsed.error.flatten(), raw)
        return
      }
      setQueue((prev) =>
        prev.some((item) => item.id === parsed.data.id) ? prev : [...prev, parsed.data]
      )
    })

    const unsubEvent = window.openpi.onSessionEvent((event) => {
      const prompt = asUiPromptEvent(event)
      if (prompt?.type !== 'ui_prompt_end' || !prompt.id) return
      removeById(prompt.id)
    })

    return () => {
      unsubRequest()
      unsubEvent()
    }
  })

  onCleanup(() => {
    // Only cancel volatile legacy prompts on unmount/reload; durable `gate:*` approvals stay
    // persisted in SQLite and replay when the renderer reloads.
    for (const item of queue()) {
      if (!isDurableGateId(item.id)) {
        void window.openpi.resolveExtensionUi({ id: item.id, cancelled: true })
      }
    }
  })

  return { request, queue, respond, dismiss }
}
