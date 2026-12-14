/**
 * capturePage.ts — viewport screenshot capture for the in-app Browser tab.
 * Structural interfaces: Electron's `WebContents`/`NativeImage` satisfy them
 * with zero casts, and tests build plain typed fakes. Returns the same
 * ok/blocked verdict shape as navigation so the toolbar can show reasons.
 */
import type { BrowserCaptureResult } from '../../../src/lib/ipc'
import { MAX_PROMPT_IMAGE_BASE64_LENGTH } from '../../../src/lib/ipc'

export interface CapturableImage {
  isEmpty(): boolean
  toPNG(): Buffer
}

export interface CapturableWebContents {
  isDestroyed(): boolean
  getTitle(): string
  getURL(): string
  capturePage(): Promise<CapturableImage>
}

function captureName(title: string, url: string): string {
  let base = title.trim()
  if (!base) {
    try {
      base = new URL(url).hostname
    } catch {
      base = ''
    }
  }
  if (!base) base = 'Browser screenshot'
  base = base.slice(0, 60).trim() || 'Browser screenshot'
  return base.toLowerCase().endsWith('.png') ? base : `${base}.png`
}

export async function captureBrowserPage(
  wc: CapturableWebContents | null
): Promise<BrowserCaptureResult> {
  if (!wc || wc.isDestroyed()) {
    return { type: 'blocked', reason: 'No page is open to capture.' }
  }
  const url = wc.getURL().trim()
  if (!url || url === 'about:blank') {
    return { type: 'blocked', reason: 'No page is open to capture.' }
  }
  // Read synchronously-accessed state before the await: if the guest view
  // closes mid-capture, post-await getters throw `Object has been destroyed`.
  const title = wc.getTitle()
  let img: CapturableImage
  try {
    img = await wc.capturePage()
  } catch {
    return { type: 'blocked', reason: 'Could not capture the browser viewport.' }
  }
  const png = img.isEmpty() ? Buffer.alloc(0) : img.toPNG()
  if (png.length === 0) {
    return { type: 'blocked', reason: 'The browser viewport is empty or hidden.' }
  }
  const data = png.toString('base64')
  if (data.length > MAX_PROMPT_IMAGE_BASE64_LENGTH) {
    return { type: 'blocked', reason: 'Screenshot exceeds the attachment size limit.' }
  }
  return { type: 'ok', data, mimeType: 'image/png', name: captureName(title, url) }
}
