import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ATTACHMENT_ID_RE } from '../src/lib/ipc/attachments'
import { isInlineMediaMime } from './attachmentMime'
import type { ConversationAttachmentStore } from './attachmentStore'

const SECURITY_HEADERS = {
  'content-security-policy': "sandbox; default-src 'none'",
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'cache-control': 'private, no-store',
  'accept-ranges': 'bytes',
} as const

function parseSingleRange(
  rawHeader: string | string[] | undefined,
  totalSize: number
): { start: number; end: number } | 'invalid' | null {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (typeof value !== 'string' || !value.trim()) return null
  if (value.includes(',')) return 'invalid'
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match) return 'invalid'
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return 'invalid'
  if (rawStart && !rawEnd) {
    const start = Number(rawStart)
    if (!Number.isSafeInteger(start) || start >= totalSize) return 'invalid'
    return { start, end: totalSize - 1 }
  }
  if (!rawStart && rawEnd) {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 }
  }
  const start = Number(rawStart)
  const end = Number(rawEnd)
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start > end ||
    start >= totalSize
  ) {
    return 'invalid'
  }
  return { start, end: Math.min(end, totalSize - 1) }
}

function sendJsonError(response: ServerResponse, status: number, error: string): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify({ error }))
}

function safeDownloadFilename(id: string): string {
  return id.slice(17).replace(/["\r\n\\]/g, '_') || 'attachment'
}

/**
 * Serves persisted conversation attachments via `GET`/`HEAD /api/files/attachment/:conversationId/:id`
 * strictly after `file-cookie` + Host + Sec-Fetch-Site verification.
 * Media (images excl. SVG, audio, video, PDF) supports single-range `206` inline playback;
 * all other files force `Content-Disposition: attachment` under `sandbox; default-src 'none'`.
 */
export async function serveAuthorizedAttachmentRequest(
  deps: {
    readonly attachmentStore: ConversationAttachmentStore
    readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
  },
  conversationIdParam: string,
  idParam: string,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  if (!/^[1-9]\d*$/.test(conversationIdParam) || !ATTACHMENT_ID_RE.test(idParam)) {
    sendJsonError(response, 404, 'not_found')
    return
  }
  const conversationId = Number(conversationIdParam)
  if (
    !Number.isSafeInteger(conversationId) ||
    !(await deps.isAuthorizedConversation(conversationId))
  ) {
    sendJsonError(response, 404, 'not_found')
    return
  }
  const resolved = deps.attachmentStore.resolveForRead(conversationId, idParam)
  if (!resolved) {
    sendJsonError(response, 404, 'not_found')
    return
  }

  let fd: number
  let stat: fs.Stats
  try {
    fd = fs.openSync(resolved.filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      fs.closeSync(fd)
      sendJsonError(response, 404, 'not_found')
      return
    }
  } catch {
    sendJsonError(response, 404, 'not_found')
    return
  }

  const inline = isInlineMediaMime(resolved.mimeType)
  const disposition = inline
    ? `inline; filename="${safeDownloadFilename(idParam)}"`
    : `attachment; filename="${safeDownloadFilename(idParam)}"`
  const isHead = request.method === 'HEAD'

  if (inline && request.headers.range) {
    const range = parseSingleRange(request.headers.range, stat.size)
    if (range === 'invalid') {
      fs.closeSync(fd)
      response.writeHead(416, {
        ...SECURITY_HEADERS,
        'content-range': `bytes */${stat.size}`,
      })
      response.end()
      return
    }
    if (range) {
      const length = range.end - range.start + 1
      response.writeHead(206, {
        ...SECURITY_HEADERS,
        'content-type': resolved.mimeType,
        'content-disposition': disposition,
        'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
        'content-length': length,
      })
      if (isHead) {
        fs.closeSync(fd)
        response.end()
        return
      }
      const stream = fs.createReadStream('', {
        fd,
        start: range.start,
        end: range.end,
        autoClose: true,
      })
      stream.on('error', () => response.destroy())
      response.on('close', () => {
        if (!stream.destroyed) stream.destroy()
      })
      stream.pipe(response)
      return
    }
  }

  response.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': resolved.mimeType,
    'content-disposition': disposition,
    'content-length': stat.size,
  })
  if (isHead || stat.size === 0) {
    fs.closeSync(fd)
    response.end()
    return
  }
  const stream = fs.createReadStream('', { fd, autoClose: true })
  stream.on('error', () => response.destroy())
  response.on('close', () => {
    if (!stream.destroyed) stream.destroy()
  })
  stream.pipe(response)
}
