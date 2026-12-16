import type { Accessor } from 'solid-js'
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
    if (res.status !== 'aborted' || deps.durableConversationId() !== conversationId) return res

    const draft = item.draftText ?? ''
    if (draft) {
      const current = deps.input()
      deps.setInput(current.trim().length > 0 ? `${draft}\n\n${current}` : draft)
    }
    deps.setQueueMode(
      deps.isStreaming() ? (item.mode === 'steer' ? 'steer' : 'followup') : 'prompt'
    )
    focusAndResizeTextarea(deps.getTextareaEl())
    return res
  }

  return { withdrawQueuedMessage, deleteQueuedMessage }
}
