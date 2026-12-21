import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { assertNoSymlinkComponents } from '../electron/services/workspacePath'
import { isPathInside } from './hostConfig'
import { isRemoteReadBlocked } from './rpc/fileHelpers'

export interface AuthorizedFileServeOptions {
  readonly resolveAuthorizedCwd: (rawCwd: string) => Promise<string | null>
}

const SAFE_INLINE_MIME_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
}

const OPEN_READ_FLAGS =
  fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)

function sendJsonError(response: ServerResponse, status: number, code: string): void {
  const payload = JSON.stringify({ error: code })
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(payload)
}

function parseSingleRange(
  header: string,
  size: number
): { ok: true; start: number; end: number } | { ok: false } {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return { ok: false }
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return { ok: false }
  if (size === 0) return { ok: false }

  if (rawStart === '') {
    const suffix = Number.parseInt(rawEnd, 10)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { ok: false }
    const start = Math.max(0, size - suffix)
    return { ok: true, start, end: size - 1 }
  }

  const start = Number.parseInt(rawStart, 10)
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { ok: false }
  if (rawEnd === '') return { ok: true, start, end: size - 1 }
  const end = Math.min(size - 1, Number.parseInt(rawEnd, 10))
  if (!Number.isSafeInteger(end) || end < start) return { ok: false }
  return { ok: true, start, end }
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function safeDownloadHeader(filePath: string): string {
  const raw = path.basename(filePath)
  let ascii = ''
  for (const ch of raw) {
    const code = ch.charCodeAt(0)
    ascii += code >= 0x20 && code <= 0x7e && ch !== '"' && ch !== '\\' && ch !== ';' ? ch : '_'
  }
  const fallback = ascii || 'file'
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(raw || 'file')}`
}

function parseQueryParams(rawUrl: string): { cwd: string; filePath: string } | null {
  let url: URL
  try {
    url = new URL(rawUrl, 'http://localhost')
  } catch {
    return null
  }
  const cwds = url.searchParams.getAll('cwd')
  const paths = url.searchParams.getAll('path')
  if (cwds.length !== 1 || paths.length !== 1) return null
  const cwd = cwds[0]
  const filePath = paths[0]
  if (!cwd || !filePath || cwd.includes('\0') || filePath.includes('\0')) return null
  return { cwd, filePath }
}

function closeQuietly(fd: number): void {
  try {
    fs.closeSync(fd)
  } catch {
    // Already closed.
  }
}

/**
 * Serves one authorized workspace file for `GET`/`HEAD /api/files/`.
 * Defends against traversal, symlinks, TOCTOU swaps, protected secrets,
 * active-content XSS, and malformed HTTP Range headers.
 */
export async function serveAuthorizedFileRequest(
  options: AuthorizedFileServeOptions,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const params = parseQueryParams(request.url ?? '/')
  if (!params) {
    sendJsonError(response, 400, 'invalid_request')
    return
  }

  const canonicalCwd = await options.resolveAuthorizedCwd(params.cwd)
  if (!canonicalCwd) {
    sendJsonError(response, 403, 'workspace_not_allowed')
    return
  }

  const workspaceRoot = path.resolve(canonicalCwd)
  const targetPath = path.resolve(workspaceRoot, params.filePath)
  if (!isPathInside(workspaceRoot, targetPath) || targetPath === workspaceRoot) {
    sendJsonError(response, 403, 'forbidden_path')
    return
  }

  let realRoot: string
  let lstat: fs.Stats
  try {
    realRoot = fs.realpathSync(workspaceRoot)
    assertNoSymlinkComponents(workspaceRoot, targetPath, 'read')
    lstat = fs.lstatSync(targetPath)
  } catch (err) {
    const code = err instanceof Error && /symlink/i.test(err.message) ? 403 : 404
    sendJsonError(response, code, code === 403 ? 'forbidden_path' : 'not_found')
    return
  }

  if (!lstat.isFile()) {
    sendJsonError(response, 404, 'not_found')
    return
  }

  if (isRemoteReadBlocked(targetPath, canonicalCwd)) {
    sendJsonError(response, 403, 'protected_path')
    return
  }

  let fd: number
  try {
    fd = fs.openSync(targetPath, OPEN_READ_FLAGS)
  } catch {
    sendJsonError(response, 403, 'forbidden_path')
    return
  }

  let openedStat: fs.Stats
  try {
    openedStat = fs.fstatSync(fd)
    const realTarget = fs.realpathSync(targetPath)
    if (
      !openedStat.isFile() ||
      openedStat.dev !== lstat.dev ||
      openedStat.ino !== lstat.ino ||
      !isPathInside(realRoot, realTarget)
    ) {
      closeQuietly(fd)
      sendJsonError(response, 403, 'forbidden_path')
      return
    }
  } catch {
    closeQuietly(fd)
    sendJsonError(response, 403, 'forbidden_path')
    return
  }

  const ext = path.extname(targetPath).toLowerCase()
  const inlineMime = SAFE_INLINE_MIME_TYPES[ext]
  const size = openedStat.size
  const baseHeaders: Record<string, string | number> = {
    'content-type': inlineMime ?? 'application/octet-stream',
    'content-security-policy': "sandbox; default-src 'none'",
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store',
    'accept-ranges': 'bytes',
  }
  if (!inlineMime) {
    baseHeaders['content-disposition'] = safeDownloadHeader(targetPath)
  }

  const rawRange = request.headers.range
  let status = 200
  let start = 0
  let end = size - 1
  if (typeof rawRange === 'string' && rawRange.trim().length > 0) {
    const parsedRange = parseSingleRange(rawRange, size)
    if (!parsedRange.ok) {
      closeQuietly(fd)
      response.writeHead(416, {
        ...baseHeaders,
        'content-range': `bytes */${size}`,
        'content-length': 0,
      })
      response.end()
      return
    }
    status = 206
    start = parsedRange.start
    end = parsedRange.end
    baseHeaders['content-range'] = `bytes ${start}-${end}/${size}`
  }

  const contentLength = size === 0 ? 0 : end - start + 1
  baseHeaders['content-length'] = contentLength
  try {
    response.writeHead(status, baseHeaders)
  } catch {
    closeQuietly(fd)
    if (!response.headersSent) sendJsonError(response, 500, 'read_failed')
    return
  }

  if (request.method === 'HEAD' || contentLength === 0) {
    closeQuietly(fd)
    response.end()
    return
  }

  const stream = fs.createReadStream('', { fd, autoClose: true, start, end })
  stream.on('error', () => {
    if (!response.headersSent) sendJsonError(response, 500, 'read_failed')
    else response.destroy()
  })
  response.on('close', () => {
    if (!stream.destroyed) stream.destroy()
  })
  stream.pipe(response)
}
