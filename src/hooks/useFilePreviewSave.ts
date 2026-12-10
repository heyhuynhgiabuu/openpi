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
    try {
      await window.openpi.writeFile(
        opts.normalizedPath(),
        opts.editBuffer(),
        opts.cwd() ?? undefined
      )
      opts.setContent(opts.editBuffer())

      if (formatOnSave()) {
        try {
          const formatted = await window.openpi.formatFile(opts.normalizedPath())
          opts.setEditBuffer(formatted)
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
