/**
 * useComposerImages.ts — paste/drag/drop wiring for composer image attachments.
 * Text paste is never intercepted; only clipboard/drop payloads that carry
 * image files are claimed.
 */
import { createSignal } from 'solid-js'
import { extractClipboardImages, extractDroppedImages } from '../../lib/attachedImages'

export function useComposerImages(deps: {
  onAddImageFiles: (files: readonly File[]) => Promise<void>
}) {
  const [dragOver, setDragOver] = createSignal(false)

  const onPaste = (e: ClipboardEvent) => {
    const files = extractClipboardImages(e.clipboardData)
    if (files.length === 0) return
    e.preventDefault()
    void deps.onAddImageFiles(files)
  }

  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    setDragOver(true)
  }

  const onDragLeave = (e: DragEvent) => {
    if (
      e.currentTarget instanceof Node &&
      e.relatedTarget instanceof Node &&
      e.currentTarget.contains(e.relatedTarget)
    ) {
      return
    }
    setDragOver(false)
  }

  const onDrop = (e: DragEvent) => {
    setDragOver(false)
    if (!e.dataTransfer?.files.length) return
    e.preventDefault()
    const files = extractDroppedImages(e.dataTransfer)
    if (files.length > 0) void deps.onAddImageFiles(files)
  }

  return { dragOver, onPaste, onDragOver, onDragLeave, onDrop }
}
