import { createRoot, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'

import {
  extractClipboardImages,
  extractDroppedImages,
  MAX_IMAGE_FILE_BYTES,
  readImageFile,
} from '../src/lib/attachedImages'
import { useImageAttachments } from '../src/hooks/useImageAttachments'
import { MAX_PROMPT_IMAGES } from '../src/lib/ipc'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function pngBytes(): Uint8Array {
  return new Uint8Array(Buffer.from(PNG_1PX, 'base64'))
}

function makeFile(bytes: Uint8Array, name = 'shot.png', type = 'image/png'): File {
  // Copy into a fresh buffer: `bytes.buffer` may be a larger pooled allocation,
  // and the AGENTS.md no-`as` rule applies to fixtures too.
  const buf = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buf).set(bytes)
  const file = new File([buf], name, { type })
  // jsdom 26 Blob lacks arrayBuffer(); browsers have it. Fill the gap so the
  // production read path is exercised as-is.
  file.arrayBuffer = async () => buf
  return file
}

describe('readImageFile', () => {
  it('reads a valid PNG and matches Buffer base64', async () => {
    const result = await readImageFile(makeFile(pngBytes()))
    expect(result.type).toBe('ok')
    if (result.type !== 'ok') return
    expect(result.data).toBe(PNG_1PX)
    expect(result.mimeType).toBe('image/png')
    expect(result.name).toBe('shot.png')
  })

  it('encodes large files in chunks identically to Buffer', async () => {
    const bytes = new Uint8Array(20000)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256
    const result = await readImageFile(makeFile(bytes, 'big.png'))
    expect(result.type).toBe('ok')
    if (result.type !== 'ok') return
    expect(result.data).toBe(Buffer.from(bytes).toString('base64'))
  })

  it('rejects svg, oversize, and empty files', async () => {
    const svg = await readImageFile(makeFile(new Uint8Array([60]), 'x.svg', 'image/svg+xml'))
    expect(svg).toEqual({
      type: 'error',
      reason: 'Unsupported image type. Use PNG, JPEG, WebP, or GIF.',
    })
    const big = await readImageFile(makeFile(new Uint8Array(MAX_IMAGE_FILE_BYTES + 1)))
    expect(big.type).toBe('error')
    if (big.type === 'error') expect(big.reason).toContain('8 MB')
    const empty = await readImageFile(makeFile(new Uint8Array(0)))
    expect(empty).toEqual({ type: 'error', reason: 'Image file is empty.' })
  })

  it('falls back to a pasted-image name when the file name is blank', async () => {
    const result = await readImageFile(makeFile(pngBytes(), '  '))
    expect(result.type).toBe('ok')
    if (result.type === 'ok') expect(result.name).toBe('Pasted image')
  })
})

describe('extractClipboardImages / extractDroppedImages', () => {
  it('extracts image files from items and ignores non-images', () => {
    const file = makeFile(pngBytes())
    const data = {
      items: [
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'file', type: 'image/png', getAsFile: () => file },
      ],
      files: [],
    }
    expect(extractClipboardImages(data)).toEqual([file])
  })

  it('drops filter to image files only', () => {
    const png = makeFile(pngBytes())
    const txt = makeFile(new Uint8Array([65]), 'a.txt', 'text/plain')
    expect(extractDroppedImages({ files: [png, txt] })).toEqual([png])
  })

  it('returns empty arrays for null data', () => {
    expect(extractClipboardImages(null)).toEqual([])
    expect(extractDroppedImages(null)).toEqual([])
  })
})

describe('useImageAttachments', () => {
  const img = (n: number) => ({ data: `data-${n}`, mimeType: 'image/png' as const })

  // Signal writes need an owned root in Solid 2 dev mode, then flush().
  function withCtx<T>(fn: (ctx: ReturnType<typeof useImageAttachments>) => T): T {
    let ctx!: ReturnType<typeof useImageAttachments>
    const dispose = createRoot((d) => {
      ctx = useImageAttachments()
      return d
    })
    try {
      return fn(ctx)
    } finally {
      dispose()
    }
  }

  it('adds, dedupes, and caps at MAX_PROMPT_IMAGES with an error', () =>
    withCtx((ctx) => {
      for (let n = 0; n < MAX_PROMPT_IMAGES; n++) expect(ctx.addImageData(img(n))).toBe(true)
      flush()
      expect(ctx.attachedImages()).toHaveLength(MAX_PROMPT_IMAGES)
      expect(ctx.imageError()).toBeNull()
      expect(ctx.addImageData(img(99))).toBe(false)
      flush()
      expect(ctx.imageError()).toContain(`${MAX_PROMPT_IMAGES} images`)
      expect(ctx.attachedImages()).toHaveLength(MAX_PROMPT_IMAGES)
    }))

  it('dedupes identical mimeType+data silently', () =>
    withCtx((ctx) => {
      expect(ctx.addImageData(img(1))).toBe(true)
      expect(ctx.addImageData(img(1))).toBe(true)
      flush()
      expect(ctx.attachedImages()).toHaveLength(1)
      expect(ctx.imageError()).toBeNull()
    }))

  it('remove clears the error', () =>
    withCtx((ctx) => {
      for (let n = 0; n < MAX_PROMPT_IMAGES; n++) ctx.addImageData(img(n))
      ctx.addImageData(img(99))
      flush()
      expect(ctx.imageError()).not.toBeNull()
      ctx.removeAttachedImage(ctx.attachedImages()[0]?.id ?? '')
      flush()
      expect(ctx.imageError()).toBeNull()
      expect(ctx.attachedImages()).toHaveLength(MAX_PROMPT_IMAGES - 1)
    }))

  it('consumeImages returns PromptImage-shaped payloads and clears state', () =>
    withCtx((ctx) => {
      ctx.addImageData({ ...img(1), name: 'one.png' })
      flush()
      const consumed = ctx.consumeImages()
      flush()
      expect(consumed).toEqual([{ data: 'data-1', mimeType: 'image/png' }])
      expect(ctx.attachedImages()).toHaveLength(0)
      expect(ctx.imageError()).toBeNull()
    }))

  it('readImageFile returns an error when arrayBuffer rejects, batch continues', () =>
    withCtx(async (ctx) => {
      const broken = makeFile(pngBytes(), 'broken.png')
      broken.arrayBuffer = async () => {
        throw new Error('read failed')
      }
      const direct = await readImageFile(broken)
      expect(direct).toEqual({ type: 'error', reason: 'Could not read image file.' })

      const good = makeFile(pngBytes(), 'good.png')
      await ctx.addImageFiles([broken, good])
      flush()
      expect(ctx.imageError()).toBe('Could not read image file.')
      expect(ctx.attachedImages()).toHaveLength(1)
      expect(ctx.attachedImages()[0]?.name).toBe('good.png')
    }))

  it('waitForPending blocks until in-flight batches finish, nothing leaks', () =>
    withCtx(async (ctx) => {
      let release!: (buf: ArrayBuffer) => void
      const gate = new Promise<ArrayBuffer>((resolve) => {
        release = resolve
      })
      const slow = makeFile(pngBytes(), 'slow.png')
      slow.arrayBuffer = async () => gate
      const pending = ctx.addImageFiles([slow])

      // Still in flight: nothing attached yet, waiter must not resolve.
      let unblocked = false
      void ctx.waitForPending().then(() => {
        unblocked = true
      })
      await Promise.resolve()
      flush()
      expect(ctx.attachedImages()).toHaveLength(0)
      expect(unblocked).toBe(false)

      const bytes = new Uint8Array(Buffer.from(PNG_1PX, 'base64'))
      const buf = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(buf).set(bytes)
      release(buf)
      await pending
      await ctx.waitForPending()
      flush()
      expect(unblocked).toBe(true)
      const consumed = ctx.consumeImages()
      flush()
      expect(consumed).toHaveLength(1)
      expect(consumed[0]?.mimeType).toBe('image/png')
      expect(ctx.attachedImages()).toHaveLength(0)
    }))

  it('trackPending holds waitForPending until a capture op lands its image', () =>
    withCtx(async (ctx) => {
      let resolveOp!: () => void
      const op = new Promise<void>((resolve) => {
        resolveOp = resolve
      }).then(() => {
        ctx.addImageData({ data: PNG_1PX, mimeType: 'image/png', name: 'Browser screenshot.png' })
      })
      ctx.trackPending(op)

      let unblocked = false
      void ctx.waitForPending().then(() => {
        unblocked = true
      })
      await Promise.resolve()
      flush()
      expect(unblocked).toBe(false)
      expect(ctx.attachedImages()).toHaveLength(0)

      resolveOp()
      await ctx.waitForPending()
      flush()
      expect(unblocked).toBe(true)
      const consumed = ctx.consumeImages()
      flush()
      expect(consumed).toEqual([{ data: PNG_1PX, mimeType: 'image/png' }])
      expect(ctx.attachedImages()).toHaveLength(0)
    }))

  it('stops reading at the cap — trailing files are never decoded', () =>
    withCtx(async (ctx) => {
      const total = MAX_PROMPT_IMAGES + 3
      const spies: ReturnType<typeof vi.fn>[] = []
      const files: File[] = []
      for (let n = 0; n < total; n++) {
        // Distinct bytes per file so dedupe cannot collapse the batch.
        const file = makeFile(new Uint8Array([n, n + 1, n + 2, n + 3]), `f${n}.png`)
        const spy = vi.fn(file.arrayBuffer)
        spies.push(spy)
        file.arrayBuffer = spy
        files.push(file)
      }
      await ctx.addImageFiles(files)
      flush()
      expect(ctx.attachedImages()).toHaveLength(MAX_PROMPT_IMAGES)
      expect(ctx.imageError()).toBe(
        `Up to ${MAX_PROMPT_IMAGES} images can be attached per message.`
      )
      for (const spy of spies.slice(0, MAX_PROMPT_IMAGES)) expect(spy).toHaveBeenCalled()
      for (const spy of spies.slice(MAX_PROMPT_IMAGES)) expect(spy).not.toHaveBeenCalled()
    }))

  it('addImageFiles records the first read error', () =>
    withCtx(async (ctx) => {
      const bad = makeFile(new Uint8Array(0), 'empty.png')
      const good = makeFile(pngBytes())
      await ctx.addImageFiles([bad, good])
      flush()
      expect(ctx.imageError()).toBe('Image file is empty.')
      expect(ctx.attachedImages()).toHaveLength(1)
    }))
})
