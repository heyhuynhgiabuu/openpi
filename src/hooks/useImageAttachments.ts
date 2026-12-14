/**
 * useImageAttachments.ts — composer state for pasted/dropped image attachments:
 * dedupe, the 4-per-message cap, errors, and `PromptImage[]` consumption.
 */
import { createSignal } from 'solid-js'
import { MAX_PROMPT_IMAGES, type PromptImage } from '../lib/ipc'
import { readImageFile, type AttachedImage } from '../lib/attachedImages'

const nextId = () => globalThis.crypto?.randomUUID?.() ?? `img-${Date.now()}`

export function useImageAttachments() {
  const [attachedImages, setAttachedImages] = createSignal<AttachedImage[]>([])
  const [imageError, setImageError] = createSignal<string | null>(null)
  // Solid 2 defers writes until flush — mutation logic reads this mirror, never the stale signal.
  let images: AttachedImage[] = []
  const syncImages = () => setAttachedImages([...images])
  const pendingReads = new Set<Promise<void>>()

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

  const addImageFiles = (files: readonly File[]): Promise<void> => {
    const op = (async () => {
      // Sequential reads that stop at the cap — a large drop must not decode
      // megabytes of files that can never attach. Applied atomically after.
      const accepted: { data: string; mimeType: PromptImage['mimeType']; name: string }[] = []
      let firstError: string | null = null
      let stoppedByCap = false
      for (const file of files) {
        if (images.length + accepted.length >= MAX_PROMPT_IMAGES) {
          stoppedByCap = true
          break
        }
        const result = await readImageFile(file)
        if (result.type === 'error') {
          firstError ??= result.reason
          continue
        }
        const dupe = (img: { data: string; mimeType: string }) =>
          img.mimeType === result.mimeType && img.data === result.data
        if (!images.some(dupe) && !accepted.some(dupe)) accepted.push(result)
      }
      for (const item of accepted) {
        if (!addImageData(item)) {
          stoppedByCap = true
          break
        }
      }
      if (firstError) setImageError(firstError)
      else if (stoppedByCap) {
        setImageError(`Up to ${MAX_PROMPT_IMAGES} images can be attached per message.`)
      } else setImageError(null)
    })()
    pendingReads.add(op)
    return op.finally(() => pendingReads.delete(op))
  }

  const trackPending = (op: Promise<unknown>): void => {
    const done = op.then(
      () => undefined,
      () => undefined
    )
    pendingReads.add(done)
    void done.finally(() => pendingReads.delete(done))
  }

  const waitForPending = async () => {
    while (pendingReads.size > 0) await Promise.all([...pendingReads])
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

  const hasImages = () => images.length > 0

  return {
    attachedImages,
    imageError,
    hasImages,
    addImageData,
    addImageFiles,
    removeAttachedImage,
    clearImageError,
    consumeImages,
    trackPending,
    waitForPending,
  }
}
