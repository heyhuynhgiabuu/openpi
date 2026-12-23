import { Paperclip, X } from '@/lib/icons'
import { createSignal, For, Show } from 'solid-js'
import {
  addPendingAttachment,
  getPendingAttachments,
  removePendingAttachment,
} from '../../lib/pendingAttachments'

export function ComposerAttachmentsRow(props: { conversationId: number | null }) {
  const [error, setError] = createSignal<string | null>(null)
  const [uploading, setUploading] = createSignal(false)
  let inputRef: HTMLInputElement | undefined

  const canUpload = () =>
    props.conversationId !== null &&
    typeof window.openpi?.uploadConversationAttachment === 'function'

  const handleFiles = async (files: FileList | null) => {
    const convId = props.conversationId
    const upload = window.openpi?.uploadConversationAttachment
    if (!files || files.length === 0 || convId === null || !upload) return
    setError(null)
    setUploading(true)
    try {
      for (const file of Array.from(files)) {
        const saved = await upload(convId, file)
        addPendingAttachment(saved)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload file')
    } finally {
      setUploading(false)
      if (inputRef) inputRef.value = ''
    }
  }

  return (
    <Show when={canUpload()}>
      <div class="flex flex-wrap items-center gap-1.5 px-2 pb-1">
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => void handleFiles(event.currentTarget.files)}
        />
        <button
          type="button"
          class="composer-tool-btn text-[11px]"
          disabled={uploading()}
          aria-label="Upload file attachment"
          onClick={() => inputRef?.click()}
        >
          <Paperclip size={11} />
          <span class="ml-1">{uploading() ? 'Uploading…' : 'Attach file'}</span>
        </button>
        <For each={getPendingAttachments(props.conversationId)}>
          {(item) => (
            <span class="inline-flex items-center gap-1 rounded border border-border bg-surface-elevated px-1.5 py-0.5 text-[11px]">
              <span class="max-w-44 truncate">{item.name}</span>
              <button
                type="button"
                aria-label={`Remove ${item.name}`}
                onClick={() => {
                  const convId = props.conversationId
                  if (convId !== null) {
                    removePendingAttachment(convId, item.id)
                    void window.openpi
                      ?.deleteConversationAttachment?.(convId, item.id)
                      .catch(() => {})
                  }
                }}
              >
                <X size={10} />
              </button>
            </span>
          )}
        </For>
        <Show when={error()}>
          {(msg) => <span class="text-[11px] text-destructive">{msg()}</span>}
        </Show>
      </div>
    </Show>
  )
}
