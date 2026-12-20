import { describe, expect, it } from 'vitest'

import { formatImageQueueLabel, preparePromptInput } from '../electron/pi/durable/inputImages'
import { makeTestModel } from './helpers/testModel'
import {
  MAX_PROMPT_IMAGES,
  MAX_PROMPT_IMAGE_BASE64_LENGTH,
  sessionPromptSchema,
} from '../src/lib/ipc'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const image = (data: string, mimeType: 'image/png' | 'image/jpeg' = 'image/png') => ({
  data,
  mimeType,
})

const visionModel = makeTestModel({ id: 'v1', name: 'Vision', input: ['text', 'image'] })
const textOnlyModel = makeTestModel({ id: 't1', name: 'TextOnly', input: ['text'] })

const passingProcessor = {
  prepare: async (bytes: Uint8Array, mimeType: string) => ({
    data: Buffer.from(bytes).toString('base64'),
    mimeType,
  }),
}
const omittingProcessor = { prepare: async () => undefined }
const resizingProcessor = {
  prepare: async (bytes: Uint8Array, mimeType: string) => ({
    data: Buffer.from(bytes).toString('base64'),
    mimeType,
    resized: { from: { width: 4000, height: 4000 }, to: { width: 1000, height: 1000 } },
  }),
}

describe('sessionPromptSchema', () => {
  it('accepts image-only and text-only prompts', () => {
    expect(sessionPromptSchema.safeParse({ text: '', images: [image(PNG_1PX)] }).success).toBe(true)
    expect(sessionPromptSchema.safeParse({ text: 'hello' }).success).toBe(true)
  })

  it('rejects empty text without images and more than 4 images', () => {
    expect(sessionPromptSchema.safeParse({ text: '' }).success).toBe(false)
    const five = Array.from({ length: MAX_PROMPT_IMAGES + 1 }, () => image(PNG_1PX))
    expect(sessionPromptSchema.safeParse({ text: 'x', images: five }).success).toBe(false)
  })

  it('rejects svg and oversized base64', () => {
    expect(
      sessionPromptSchema.safeParse({
        text: 'x',
        images: [{ data: PNG_1PX, mimeType: 'image/svg+xml' }],
      }).success
    ).toBe(false)
    expect(
      sessionPromptSchema.safeParse({
        text: 'x',
        images: [image('A'.repeat(MAX_PROMPT_IMAGE_BASE64_LENGTH + 1))],
      }).success
    ).toBe(false)
  })
})

describe('preparePromptInput', () => {
  it('passes text-only input through as a string', async () => {
    const result = await preparePromptInput({ text: 'hello' })
    expect(result).toEqual({ type: 'ok', content: 'hello', displayText: 'hello' })
  })

  it('rejects images for a non-vision model', async () => {
    const result = await preparePromptInput({
      text: 'look',
      images: [image(PNG_1PX)],
      model: textOnlyModel,
      processor: passingProcessor,
    })
    expect(result).toEqual({
      type: 'error',
      message:
        'Model TextOnly does not accept image input. Switch to a vision-capable model, or pass the file path to a vision subagent preset.',
    })
  })

  it('fits images and appends resize notes as trailing text', async () => {
    const result = await preparePromptInput({
      text: 'look',
      images: [image(PNG_1PX)],
      model: visionModel,
      processor: resizingProcessor,
    })
    expect(result.type).toBe('ok')
    if (result.type !== 'ok') return
    expect(Array.isArray(result.content)).toBe(true)
    if (!Array.isArray(result.content)) return
    const types = result.content.map((part) => part.type)
    expect(types).toEqual(['text', 'image', 'text'])
    const note = result.content[2]
    expect(note.type).toBe('text')
    if (note.type === 'text') {
      expect(note.text).toMatch(/resized|4000|1000/i)
      // Text parts are joined with '' downstream, so notes need a leading break.
      expect(note.text.startsWith('\n\n')).toBe(true)
    }
  })

  it('rejects malformed base64 with a processor', async () => {
    const result = await preparePromptInput({
      text: '',
      images: [image('not-base64!!!')],
      processor: passingProcessor,
    })
    expect(result).toEqual({ type: 'error', message: 'Attached image data is invalid.' })
  })

  it('rejects malformed base64 without a processor', async () => {
    const result = await preparePromptInput({
      text: '',
      images: [image('not-base64!!!')],
    })
    expect(result).toEqual({ type: 'error', message: 'Attached image data is invalid.' })
  })

  it('surfaces the omission note when the processor cannot prepare', async () => {
    const result = await preparePromptInput({
      text: '',
      images: [image(PNG_1PX)],
      processor: omittingProcessor,
    })
    expect(result.type).toBe('error')
    if (result.type === 'error') expect(result.message).toContain('cannot be prepared')
  })

  it('rejects empty image data', async () => {
    const result = await preparePromptInput({
      text: '',
      images: [image(Buffer.from('').toString('base64') || ' ')],
      processor: passingProcessor,
    })
    // Base64 of nothing is the empty string — schema blocks it upstream, but a
    // whitespace-only payload still decodes to zero bytes here.
    expect(result.type).toBe('error')
    if (result.type === 'error') expect(result.message).toBe('Attached image data is invalid.')
  })

  it('falls back to passthrough without a processor when within limits', async () => {
    const result = await preparePromptInput({
      text: 'look',
      images: [image(PNG_1PX)],
      model: visionModel,
    })
    expect(result.type).toBe('ok')
    if (result.type !== 'ok' || !Array.isArray(result.content)) return
    expect(result.content[1]).toEqual({ type: 'image', data: PNG_1PX, mimeType: 'image/png' })
  })

  it('rejects oversized images without a processor', async () => {
    const result = await preparePromptInput({
      text: 'look',
      images: [image('A'.repeat(5 * 1024 * 1024))],
    })
    expect(result).toEqual({
      type: 'error',
      message: 'Attached image exceeds the model size limit and image resizing is unavailable.',
    })
  })

  it('formats the display label with and without text', () => {
    expect(formatImageQueueLabel('look at this', 2)).toBe('look at this [2 images]')
    expect(formatImageQueueLabel('', 1)).toBe('[1 image]')
    expect(formatImageQueueLabel('', 3)).toBe('[3 images]')
  })
})
