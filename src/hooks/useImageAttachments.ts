/**
 * useImageAttachments.ts — composer state for pasted/dropped image attachments:
 * dedupe, the 4-per-message cap, first-error surfacing, and consumption into
 * `PromptImage[]` on send.
 */
import { createSignal } from 'solid-js'
import { MAX_PROMPT_IMAGES, type PromptImage } from '../lib/ipc'
import { readImageFile, type AttachedImage } from '../lib/attachedImages'

const nextId = () => globalThis.crypto?.randomUUID?.() ?? `img-${Date.now()}`

export function useImageAttachments() {
  const [attachedImages, setAttachedImages] = createSignal<AttachedImage[]>([])
  const [imageError, setImageError] = createSignal<string | null>(null)
  // Solid 2 schedules out-of-scope writes until flush — mutation logic must
  // not read the signal back (stale mid-batch), so this mirror is the truth.
  let images: AttachedImage[] = []
  const syncImages = () => setAttachedImages([...images])

  const addImageData = (input: {
    data: string
    mimeType: PromptImage['mimeType']
    name?: string
  }): boolean => {
    if (images.some((img) => img.mimeType === input.mimeType && img.data === input.data)) {
      return true
    }
    if (images.length >= MAX_PROMPT_IMAGES) {
      setImageError(`Up to ${MAX_PROMPT_IMAGES} images can be attached per message.`)
      return false
    }
    setImageError(null)
    images = [
      ...images,
      {
        id: nextId(),
        data: input.data,
        mimeType: input.mimeType,
        name: input.name ?? 'Screenshot',
      },
    ]
    syncImages()
    return true
  }

  const addImageFiles = async (files: readonly File[]): Promise<void> => {
    let firstError: string | null = null
    let stoppedByCap = false
    for (const file of files) {
      const result = await readImageFile(file)
      if (result.type === 'error') {
        firstError ??= result.reason
        continue
      }
      if (!addImageData(result)) {
        stoppedByCap = true
        break
      }
    }
    if (firstError) setImageError(firstError)
    else if (!stoppedByCap) setImageError(null)
  }

  const removeAttachedImage = (id: string) => {
    images = images.filter((img) => img.id !== id)
    syncImages()
    setImageError(null)
  }

  const clearImageError = () => setImageError(null)

  const consumeImages = (): PromptImage[] => {
    const consumed = images.map(({ data, mimeType }) => ({ data, mimeType }))
    images = []
    syncImages()
    setImageError(null)
    return consumed
  }

  return {
    attachedImages,
    imageError,
    addImageData,
    addImageFiles,
    removeAttachedImage,
    clearImageError,
    consumeImages,
  }
}
