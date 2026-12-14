/**
 * inputImages.ts — validation, vision gate, and Photon fitting for images
 * attached to prompt/steer/follow-up input, plus the display label the
 * transcript shows for them. Owned by the durable adapter: the only place
 * pi-ai/pi-durable image types are assembled into `UserInput` content arrays.
 */
import type { Api, ImageContent, Model, TextContent } from '@earendil-works/pi-ai'
import type { UserInput } from '@earendil-works/pi-durable'
import { fitImage } from '@earendil-works/pi-durable/images/fit'
import { imageLimits, type ImageProcessor } from '@earendil-works/pi-durable/tools'

// `fromBase64`/`INLINE_IMAGE_TYPES` live in pi-durable's internal image-processor
// module and are not re-exported publicly; main is Node, so Buffer decodes, and
// the inline set mirrors pi-durable's (identical to the IPC mime enum).
const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])
import type { ModelInfo, PromptImage } from '../../../src/lib/ipc'
import type { OpenPiModelsRuntime } from '../../services/credentials/modelsRuntime'
import type { MultiDurableHarness } from './multiHarnessTypes'

export type PreparePromptInputResult =
  | { type: 'ok'; content: UserInput; displayText: string }
  | { type: 'error'; message: string }

export function formatImageQueueLabel(text: string, count: number): string {
  const suffix = `[${count} image${count === 1 ? '' : 's'}]`
  return text ? `${text} ${suffix}` : suffix
}

export async function preparePromptInput(options: {
  text: string
  images?: PromptImage[]
  model?: Model<Api>
  processor?: ImageProcessor
}): Promise<PreparePromptInputResult> {
  const { text, images, model, processor } = options
  if (!images?.length) return { type: 'ok', content: text, displayText: text }
  if (model && !model.input.includes('image')) {
    return {
      type: 'error',
      message: `Model ${model.name || model.id} does not accept image input.`,
    }
  }
  const limits = imageLimits(model)
  const prepared: ImageContent[] = []
  const notes: string[] = []
  for (const img of images) {
    if (processor) {
      let bytes: Uint8Array
      try {
        bytes = new Uint8Array(Buffer.from(img.data, 'base64'))
      } catch {
        return { type: 'error', message: 'Attached image data is invalid.' }
      }
      if (bytes.byteLength === 0) {
        return { type: 'error', message: 'Attached image data is invalid.' }
      }
      const fitted = await fitImage(bytes, img.mimeType, limits, processor)
      if (fitted.kind === 'omitted') return { type: 'error', message: fitted.note }
      prepared.push(fitted.image)
      notes.push(...fitted.notes)
    } else {
      // No Photon processor: only pass through already-inline types within limits.
      if (!INLINE_IMAGE_TYPES.has(img.mimeType) || img.data.length > limits.maxBytes) {
        return {
          type: 'error',
          message: 'Attached image exceeds the model size limit and image resizing is unavailable.',
        }
      }
      prepared.push({ type: 'image', data: img.data, mimeType: img.mimeType })
    }
  }
  const content: (TextContent | ImageContent)[] = []
  if (text.length > 0) content.push({ type: 'text', text })
  content.push(...prepared)
  if (notes.length > 0) content.push({ type: 'text', text: notes.join('\n') })
  return {
    type: 'ok',
    content,
    displayText: formatImageQueueLabel(text, images.length),
  }
}

/**
 * Resolve the active model (when known) and the harness image processor, then
 * prepare. Without images this is a cheap passthrough — no runtime lookups.
 */
export async function prepareActivePromptInput(
  active: { model: ModelInfo | null },
  text: string,
  images: PromptImage[] | undefined,
  deps: {
    harness: MultiDurableHarness
    getModelsRuntime: () => Promise<OpenPiModelsRuntime>
  }
): Promise<PreparePromptInputResult> {
  if (!images?.length) return preparePromptInput({ text })
  let model: Model<Api> | undefined
  if (active.model) {
    const runtime = await deps.getModelsRuntime()
    model = runtime.models.getModel(active.model.provider, active.model.id)
  }
  const processor = await deps.harness.getImageProcessor()
  return preparePromptInput({ text, images, model, processor })
}
