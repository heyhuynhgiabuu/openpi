/**
 * attachedImages.ts — pure helpers for composer image attachments: reading and
 * validating image Files (paste/drop) into base64 `PromptImage` payloads, and
 * extracting image files from clipboard and drop events. No Solid, no DOM state.
 */
import { MAX_PROMPT_IMAGE_BASE64_LENGTH, promptImageMimeTypeSchema, type PromptImage } from './ipc'

export interface AttachedImage {
  id: string
  data: string
  mimeType: PromptImage['mimeType']
  name: string
}

export const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024

export type ReadImageFileResult =
  | { type: 'ok'; data: string; mimeType: PromptImage['mimeType']; name: string }
  | { type: 'error'; reason: string }

/** Standard base64 in 8 KiB chunks — one `String.fromCharCode(...bytes)` overflows the stack. */
function toBase64Chunked(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return globalThis.btoa(out)
}

export async function readImageFile(file: File): Promise<ReadImageFileResult> {
  const mime = promptImageMimeTypeSchema.safeParse(file.type)
  if (!mime.success) {
    return { type: 'error', reason: 'Unsupported image type. Use PNG, JPEG, WebP, or GIF.' }
  }
  if (file.size === 0) return { type: 'error', reason: 'Image file is empty.' }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    return { type: 'error', reason: 'Image exceeds the 8 MB attachment limit.' }
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return { type: 'error', reason: 'Could not read image file.' }
  }
  const data = toBase64Chunked(bytes)
  if (data.length > MAX_PROMPT_IMAGE_BASE64_LENGTH) {
    return { type: 'error', reason: 'Image exceeds the 8 MB attachment limit.' }
  }
  return {
    type: 'ok',
    data,
    mimeType: mime.data,
    name: file.name.trim() || 'Pasted image',
  }
}

/** Narrow structural view of `DataTransfer` — real transfers satisfy it, tests build it directly. */
export interface DataTransferItemLike {
  kind: string
  type: string
  getAsFile: () => File | null
}

export interface DataTransferLike {
  items?: ArrayLike<DataTransferItemLike>
  files?: ArrayLike<File>
}

/** Image files on the clipboard (screenshots, copied images). */
export function extractClipboardImages(data: DataTransferLike | null): File[] {
  if (!data) return []
  const files: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (file) files.push(file)
  }
  if (files.length > 0) return files
  return Array.from(data.files ?? []).filter((file) => file.type.startsWith('image/'))
}

/** Image files from a drag-drop payload. */
export function extractDroppedImages(data: DataTransferLike | null): File[] {
  if (!data) return []
  return Array.from(data.files ?? []).filter((file) => file.type.startsWith('image/'))
}
