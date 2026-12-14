import { describe, expect, it } from 'vitest'

import {
  captureBrowserPage,
  type CapturableImage,
  type CapturableWebContents,
} from '../electron/services/browser/capturePage'
import { MAX_PROMPT_IMAGE_BASE64_LENGTH } from '../src/lib/ipc'

function fakeImage(png: Buffer, empty = false): CapturableImage {
  return {
    isEmpty: () => empty,
    toPNG: () => png,
  }
}

interface FakeOptions {
  destroyed?: boolean
  title?: string
  url?: string
  image?: CapturableImage
  captureError?: boolean
}

function fakeWebContents(options: FakeOptions): CapturableWebContents {
  return {
    isDestroyed: () => options.destroyed ?? false,
    getTitle: () => options.title ?? '',
    getURL: () => options.url ?? 'https://example.com/page',
    capturePage: async () => {
      if (options.captureError) throw new Error('capture failed')
      return options.image ?? fakeImage(Buffer.from('png-bytes'))
    },
  }
}

const PNG = Buffer.from('png-bytes')

describe('captureBrowserPage', () => {
  it('blocks when there is no webContents or it is destroyed', async () => {
    expect(await captureBrowserPage(null)).toEqual({
      type: 'blocked',
      reason: 'No page is open to capture.',
    })
    expect(await captureBrowserPage(fakeWebContents({ destroyed: true }))).toEqual({
      type: 'blocked',
      reason: 'No page is open to capture.',
    })
  })

  it('blocks on empty and about:blank urls', async () => {
    for (const url of ['', 'about:blank']) {
      expect(await captureBrowserPage(fakeWebContents({ url }))).toEqual({
        type: 'blocked',
        reason: 'No page is open to capture.',
      })
    }
  })

  it('blocks when capturePage rejects', async () => {
    expect(await captureBrowserPage(fakeWebContents({ captureError: true }))).toEqual({
      type: 'blocked',
      reason: 'Could not capture the browser viewport.',
    })
  })

  it('blocks on empty or zero-byte images', async () => {
    expect(await captureBrowserPage(fakeWebContents({ image: fakeImage(PNG, true) }))).toEqual({
      type: 'blocked',
      reason: 'The browser viewport is empty or hidden.',
    })
    expect(
      await captureBrowserPage(fakeWebContents({ image: fakeImage(Buffer.alloc(0)) }))
    ).toEqual({ type: 'blocked', reason: 'The browser viewport is empty or hidden.' })
  })

  it('blocks when the base64 payload exceeds the attachment limit', async () => {
    const big = Buffer.alloc(Math.ceil((MAX_PROMPT_IMAGE_BASE64_LENGTH * 3) / 4) + 1)
    const result = await captureBrowserPage(fakeWebContents({ image: fakeImage(big) }))
    expect(result).toEqual({
      type: 'blocked',
      reason: 'Screenshot exceeds the attachment size limit.',
    })
  })

  it('captures a valid page with the title-based chip name', async () => {
    const result = await captureBrowserPage(fakeWebContents({ title: 'Example Domain' }))
    expect(result).toEqual({
      type: 'ok',
      data: PNG.toString('base64'),
      mimeType: 'image/png',
      name: 'Example Domain.png',
    })
  })

  it('falls back to the hostname, then to a generic name', async () => {
    const host = await captureBrowserPage(fakeWebContents({ title: '  ' }))
    expect(host.type).toBe('ok')
    if (host.type === 'ok') expect(host.name).toBe('example.com.png')

    const generic = await captureBrowserPage(
      fakeWebContents({ title: '', url: 'http://localhost' })
    )
    expect(generic.type).toBe('ok')
    if (generic.type === 'ok') expect(generic.name).toBe('localhost.png')

    // data: urls have an empty hostname — the generic fallback name applies.
    const fallback = await captureBrowserPage(
      fakeWebContents({ title: '', url: 'data:text/html,hi' })
    )
    expect(fallback.type).toBe('ok')
    if (fallback.type === 'ok') expect(fallback.name).toBe('Browser screenshot.png')
  })

  it('truncates long titles and does not double-append .png', async () => {
    const long = 'T'.repeat(100)
    const result = await captureBrowserPage(fakeWebContents({ title: long }))
    expect(result.type).toBe('ok')
    if (result.type !== 'ok') return
    expect(result.name.length).toBeLessThanOrEqual(64)
    expect(result.name.endsWith('.png')).toBe(true)

    const already = await captureBrowserPage(fakeWebContents({ title: 'shot.PNG' }))
    expect(already.type).toBe('ok')
    if (already.type === 'ok') expect(already.name).toBe('shot.PNG')
  })
})
