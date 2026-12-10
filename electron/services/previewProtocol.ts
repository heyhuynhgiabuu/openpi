import { randomUUID } from 'node:crypto'
import type { CustomScheme, IpcMain } from 'electron'
import { protocol } from 'electron'
import {
  disposeHtmlPreviewRequestSchema,
  HTML_PREVIEW_MAX_BYTES,
  IPC,
  type SetHtmlPreviewResult,
  setHtmlPreviewRequestSchema,
} from '../../src/lib/ipc'

export const PREVIEW_SCHEME = 'openpi-preview'
export const MAX_PREVIEW_SLOTS = 32

export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
].join('; ')

export const PREVIEW_PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=()',
  'camera=()',
  'clipboard-read=()',
  'clipboard-write=()',
  'display-capture=()',
  'fullscreen=()',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=()',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'serial=()',
  'usb=()',
  'xr-spatial-tracking=()',
].join(', ')

interface PreviewSlot {
  html: string
  ownerWebContentsId: number
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const previewSlots = new Map<string, PreviewSlot>()

export function previewSchemeDefinition(): CustomScheme {
  return {
    scheme: PREVIEW_SCHEME,
    privileges: {
      standard: true,
      secure: false,
      bypassCSP: false,
      allowServiceWorkers: false,
      supportFetchAPI: false,
      corsEnabled: false,
    },
  }
}

export function extractPreviewToken(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== `${PREVIEW_SCHEME}:`) return null
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null
    const host = parsed.hostname.toLowerCase()
    return UUID_RE.test(host) ? host : null
  } catch {
    return null
  }
}

export function isActivePreviewUrl(rawUrl: string): boolean {
  const token = extractPreviewToken(rawUrl)
  return token !== null && previewSlots.has(token)
}

export function setPreviewSlot(
  html: string,
  ownerWebContentsId: number,
  previousToken?: string
): SetHtmlPreviewResult {
  if (Buffer.byteLength(html, 'utf8') > HTML_PREVIEW_MAX_BYTES) {
    throw new Error(`HTML preview exceeds ${HTML_PREVIEW_MAX_BYTES} byte limit`)
  }
  if (previousToken) {
    disposePreviewSlot(previousToken, ownerWebContentsId)
  }
  while (previewSlots.size >= MAX_PREVIEW_SLOTS) {
    const oldest = previewSlots.keys().next().value
    if (oldest === undefined) break
    previewSlots.delete(oldest)
  }
  const token = randomUUID().toLowerCase()
  previewSlots.set(token, { html, ownerWebContentsId })
  return { token, url: `${PREVIEW_SCHEME}://${token}/` }
}

export function disposePreviewSlot(token: string, ownerWebContentsId: number): boolean {
  const normalized = token.toLowerCase()
  const slot = previewSlots.get(normalized)
  if (!slot || slot.ownerWebContentsId !== ownerWebContentsId) return false
  return previewSlots.delete(normalized)
}

export function clearPreviewSlotsForOwner(ownerWebContentsId: number): number {
  let removed = 0
  for (const [token, slot] of previewSlots) {
    if (slot.ownerWebContentsId === ownerWebContentsId) {
      previewSlots.delete(token)
      removed++
    }
  }
  return removed
}

export function buildPreviewResponse(requestUrl: string): Response {
  const token = extractPreviewToken(requestUrl)
  const slot = token ? previewSlots.get(token) : undefined
  if (!slot) {
    return new Response('Preview not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  return new Response(slot.html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `${PREVIEW_CSP};`,
      'Permissions-Policy': PREVIEW_PERMISSIONS_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    },
  })
}

export function handlePreviewProtocol(): void {
  protocol.handle(PREVIEW_SCHEME, (request) => buildPreviewResponse(request.url))
}

export function registerHtmlPreviewIpc(ipcMain: IpcMain): void {
  ipcMain.handle(IPC.SET_HTML_PREVIEW, (event, payload: unknown): SetHtmlPreviewResult => {
    const parsed = setHtmlPreviewRequestSchema.parse(payload)
    return setPreviewSlot(parsed.html, event.sender.id, parsed.previousToken)
  })

  ipcMain.handle(IPC.DISPOSE_HTML_PREVIEW, (event, payload: unknown): void => {
    const parsed = disposeHtmlPreviewRequestSchema.parse(payload)
    disposePreviewSlot(parsed.token, event.sender.id)
  })
}

export function resetPreviewSlotsForTests(): void {
  previewSlots.clear()
}
