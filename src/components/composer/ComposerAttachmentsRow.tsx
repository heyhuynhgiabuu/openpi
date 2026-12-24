import { Paperclip, X } from '@/lib/icons'
import { createMemo, createSignal, createTrackedEffect, For, Show } from 'solid-js'
import type { ConversationAttachment } from '../../lib/ipc/attachments'
import {
  addPendingAttachment,
  getPendingAttachments,
  getUploadingAttachmentCount,
  removePendingAttachment,
  trackPendingUpload,
} from '../../lib/pendingAttachments'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'

export function ComposerAttachmentsRow(props: {
  conversationId: number | null
  cwd?: string | null
}) {
  const [error, setError] = createSignal<string | null>(null)
  const [savedItems, setSavedItems] = createSignal<ConversationAttachment[]>([])
  let inputRef: HTMLInputElement | undefined
  let loadSeq = 0

  const isRemote = () => isRemoteWorkspaceKey(props.cwd)
  const uploading = () => getUploadingAttachmentCount(props.conversationId) > 0
  const canUpload = () =>
    props.conversationId !== null &&
    !isRemote() &&
    typeof window.openpi?.uploadConversationAttachment === 'function'

  const refreshSaved = (convId: number | null, remote = isRemote()) => {
    const list = window.openpi?.listConversationAttachments
    const seq = ++loadSeq
    if (convId === null || remote || typeof list !== 'function') {
      setSavedItems([])
      return
    }
    void list(convId)
      .then((items) => {
        if (seq === loadSeq && props.conversationId === convId && !isRemote()) setSavedItems(items)
      })
      .catch(() => {
        if (seq === loadSeq && props.conversationId === convId) setSavedItems([])
      })
  }

  createTrackedEffect(() => {
    const convId = props.conversationId
    const remote = isRemote()
    setError(null)
    setSavedItems([])
    refreshSaved(convId, remote)
  })

  const pendingItems = createMemo(() => getPendingAttachments(props.conversationId))
  const savedOnlyItems = createMemo(() => {
    const pendingIds = new Set(pendingItems().map((item) => item.id))
    return savedItems().filter((item) => !pendingIds.has(item.id))
  })

  const handleFiles = async (files: FileList | null) => {
    const convId = props.conversationId
    const upload = window.openpi?.uploadConversationAttachment
    if (!files || files.length === 0 || convId === null || isRemote() || !upload) return
    setError(null)
    const batch = (async () => {
      for (const file of Array.from(files)) {
        const saved = await upload(convId, file)
        addPendingAttachment(saved)
      }
    })()
    try {
      await trackPendingUpload(convId, batch)
    } catch (err) {
      if (props.conversationId === convId) {
        setError(err instanceof Error ? err.message : 'Failed to upload file')
      }
    } finally {
      if (props.conversationId === convId) refreshSaved(convId)
      if (inputRef) inputRef.value = ''
    }
  }

  const handleDelete = (item: ConversationAttachment) => {
    const convId = props.conversationId
    if (convId === null) return
    removePendingAttachment(convId, item.id)
    setSavedItems((prev) => prev.filter((a) => a.id !== item.id))
    const done = () => {
      if (props.conversationId === convId) refreshSaved(convId)
    }
    void window.openpi?.deleteConversationAttachment?.(convId, item.id).then(done, done)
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
        <For each={pendingItems()}>
          {(item) => (
            <span class="inline-flex items-center gap-1 rounded border border-border bg-surface-elevated px-1.5 py-0.5 text-[11px]">
              <span class="max-w-44 truncate">{item.name}</span>
              <button
                type="button"
                aria-label={`Remove ${item.name}`}
                onClick={() => handleDelete(item)}
              >
                <X size={10} />
              </button>
            </span>
          )}
        </For>
        <For each={savedOnlyItems()}>
          {(item) => (
            <span class="inline-flex items-center gap-1 rounded border border-border/70 px-1.5 py-0.5 text-[11px] text-muted-foreground">
              <span class="max-w-44 truncate">{item.name}</span>
              <button
                type="button"
                aria-label={`Delete saved ${item.name}`}
                onClick={() => handleDelete(item)}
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
