import { type Accessor, createTrackedEffect, untrack } from 'solid-js'
import type { AbortSubmissionResult, OpenPiQueuedItem } from '../../lib/ipc'
import type { QueueMode } from './sessionEventPipe'

export interface QueueActionDeps {
  durableConversationId: Accessor<number | null>
  isStreaming: Accessor<boolean>
  input: Accessor<string>
  setInput: (value: string) => void
  setQueueMode: (mode: QueueMode) => void
  getTextareaEl: () => HTMLTextAreaElement | undefined
  setError: (err: string | null) => void
}

function focusAndResizeTextarea(el: HTMLTextAreaElement | undefined): void {
  if (!el) return
  requestAnimationFrame(() => {
    el.focus()
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  })
}

export function createQueueActions(deps: QueueActionDeps) {
  const pendingByConversation = new Map<number, { draft: string; mode: 'steer' | 'followUp' }>()

  const applyWithdrawnDraft = (draft: string, mode: 'steer' | 'followUp'): void => {
    if (draft) {
      const current = untrack(deps.input)
      deps.setInput(current.trim().length > 0 ? `${draft}\n\n${current}` : draft)
    }
    deps.setQueueMode(
      untrack(deps.isStreaming) ? (mode === 'steer' ? 'steer' : 'followup') : 'prompt'
    )
    focusAndResizeTextarea(deps.getTextareaEl())
  }

  createTrackedEffect(() => {
    const id = deps.durableConversationId()
    if (id === null) return
    const pending = pendingByConversation.get(id)
    if (!pending) return
    pendingByConversation.delete(id)
    applyWithdrawnDraft(pending.draft, pending.mode)
  })

  const abortItem = async (
    conversationId: number,
    submissionId: number
  ): Promise<AbortSubmissionResult> => {
    try {
      return await window.openpi.abortSubmission({ conversationId, submissionId })
    } catch (err) {
      deps.setError(err instanceof Error ? err.message : String(err))
      return { status: 'not_found' }
    }
  }

  const deleteQueuedMessage = async (item: OpenPiQueuedItem): Promise<AbortSubmissionResult> => {
    const conversationId = deps.durableConversationId()
    if (conversationId === null) return { status: 'not_found' }
    return abortItem(conversationId, item.id)
  }

  const withdrawQueuedMessage = async (item: OpenPiQueuedItem): Promise<AbortSubmissionResult> => {
    const conversationId = deps.durableConversationId()
    if (conversationId === null) return { status: 'not_found' }
    const res = await abortItem(conversationId, item.id)
    if (res.status !== 'aborted') return res

    const draft = item.draftText ?? ''
    if (deps.durableConversationId() === conversationId) {
      applyWithdrawnDraft(draft, item.mode)
      return res
    }
    if (draft) {
      const prior = pendingByConversation.get(conversationId)
      pendingByConversation.set(conversationId, {
        draft: prior ? `${draft}\n\n${prior.draft}` : draft,
        mode: item.mode,
      })
    }
    return res
  }

  return { withdrawQueuedMessage, deleteQueuedMessage }
}
