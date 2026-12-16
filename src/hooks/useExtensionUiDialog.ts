import {
  dismissExtensionUiById,
  respondExtensionUiById,
  useExtensionUiStore,
} from '../lib/extensionUiStore'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../lib/extensionUiTypes'

export interface UseExtensionUiDialogOptions {
  /** Predicate returning true for requests handled inline by another surface (e.g. subagent pane). */
  suppress?: (request: ExtensionUiRequest) => boolean
}

export function useExtensionUiDialog(options?: UseExtensionUiDialogOptions) {
  const store = useExtensionUiStore()

  const queue = (): ExtensionUiRequest[] => {
    const all = store.queue()
    const suppress = options?.suppress
    return suppress ? all.filter((item) => !suppress(item)) : [...all]
  }

  const request = (): ExtensionUiRequest | null => queue()[0] ?? null

  const respond = (partial: Omit<ExtensionUiResponse, 'id'>) => {
    const current = request()
    if (!current) return
    respondExtensionUiById(current.id, partial)
  }

  const dismiss = () => {
    const current = request()
    if (!current) return
    dismissExtensionUiById(current.id)
  }

  return { request, queue, respond, dismiss }
}
