import { createSignal, onCleanup, type Accessor, type Setter } from 'solid-js'

export interface UseFilePreviewSaveOpts {
  cwd: Accessor<string>
  normalizedPath: Accessor<string>
  readOnly: Accessor<boolean>
  isImage: Accessor<boolean>
  truncated: Accessor<boolean>
  isDirty: Accessor<boolean>
  content: Accessor<string | null>
  setContent: Setter<string | null>
  editBuffer: Accessor<string>
  setEditBuffer: Setter<string>
}

export function useFilePreviewSave(opts: UseFilePreviewSaveOpts) {
  const [saving, setSaving] = createSignal(false)
  const [saveStatus, setSaveStatus] = createSignal<'idle' | 'saved' | 'error'>('idle')
  const [formatOnSave, setFormatOnSave] = createSignal(false)
  const [saveError, setSaveError] = createSignal<string | null>(null)
  let saveStatusTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (saveStatusTimer) clearTimeout(saveStatusTimer)
  })

  const handleSave = async () => {
    if (
      opts.readOnly() ||
      opts.isImage() ||
      opts.truncated() ||
      opts.content() === null ||
      !opts.isDirty() ||
      saving()
    ) {
      return
    }
    setSaving(true)
    setSaveStatus('idle')
    setSaveError(null)
    // What is written is what counts as saved: text typed while the write (or format) is in
    // flight stays in the buffer and keeps the file dirty.
    const snapshot = opts.editBuffer()
    try {
      await window.openpi.writeFile(opts.normalizedPath(), snapshot, opts.cwd() ?? undefined)
      opts.setContent(snapshot)

      if (formatOnSave()) {
        try {
          const formatted = await window.openpi.formatFile(opts.normalizedPath())
          // The formatter rewrote the file on disk; only replace the buffer if it is unchanged.
          if (opts.editBuffer() === snapshot) opts.setEditBuffer(formatted)
          opts.setContent(formatted)
        } catch {
          // Format failure is non-fatal — file was already saved.
        }
      }

      setSaveStatus('saved')
      if (saveStatusTimer) clearTimeout(saveStatusTimer)
      saveStatusTimer = setTimeout(() => setSaveStatus('idle'), 1400)
    } catch (err) {
      setSaveStatus('error')
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return {
    saving,
    saveStatus,
    formatOnSave,
    setFormatOnSave,
    saveError,
    handleSave,
  }
}
