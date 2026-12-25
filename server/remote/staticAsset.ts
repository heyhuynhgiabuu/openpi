import type { BigIntStats } from 'node:fs'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import zlib from 'node:zlib'

export const MIN_COMPRESS_BYTES = 1024
export const MAX_ACCEPT_ENCODING_CHARS = 512

export type ContentEncoding = 'br' | 'gzip' | 'identity'

export interface EncodingPreference {
  readonly encoding: ContentEncoding
  readonly allowIdentityFallback: boolean
}

export interface CompressAssetOptions {
  readonly allowIdentityFallback?: boolean
}

export interface EncodedStaticAsset {
  readonly body: Buffer
  readonly encoding: ContentEncoding
}

export interface OpenedRegularFile {
  readonly handle: fsPromises.FileHandle
  readonly stat: BigIntStats
}

const Q_VALUE_RE = /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/

function isContentEncoding(token: string): token is ContentEncoding {
  return token === 'br' || token === 'gzip' || token === 'identity'
}

/**
 * Parses `Accept-Encoding` strictly for `br`, `gzip`, and `identity`, honoring
 * `q=0` (including `identity;q=0`), ignoring `*`, and preserving fallback policy.
 */
export function negotiateEncodingPreference(
  acceptEncoding: string | string[] | undefined
): EncodingPreference {
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : acceptEncoding
  if (!raw || raw.length > MAX_ACCEPT_ENCODING_CHARS) {
    return { encoding: 'identity', allowIdentityFallback: true }
  }

  const prefs: Record<ContentEncoding, { q: number | null; forbidden: boolean }> = {
    br: { q: null, forbidden: false },
    gzip: { q: null, forbidden: false },
    identity: { q: null, forbidden: false },
  }

  for (const part of raw.split(',')) {
    const segments = part.split(';')
    const token = (segments[0] ?? '').trim().toLowerCase()
    if (!isContentEncoding(token)) continue

    let q = 1
    let sawQ = false
    let valid = true
    for (let i = 1; i < segments.length; i += 1) {
      const param = (segments[i] ?? '').trim()
      if (!param) continue
      const eq = param.indexOf('=')
      if (eq === -1) {
        valid = false
        break
      }
      const key = param.slice(0, eq).trim().toLowerCase()
      const value = param.slice(eq + 1).trim()
      if (key !== 'q' || sawQ || !Q_VALUE_RE.test(value)) {
        valid = false
        break
      }
      sawQ = true
      q = Number(value)
    }
    if (!valid) continue

    const entry = prefs[token]
    if (q === 0) {
      entry.forbidden = true
      entry.q = 0
    } else if (!entry.forbidden) {
      entry.q = entry.q === null ? q : Math.max(entry.q, q)
    }
  }

  const effectiveBr = !prefs.br.forbidden && prefs.br.q !== null ? prefs.br.q : 0
  const effectiveGzip = !prefs.gzip.forbidden && prefs.gzip.q !== null ? prefs.gzip.q : 0
  const effectiveIdentity =
    !prefs.identity.forbidden && prefs.identity.q !== null ? prefs.identity.q : 0
  const allowIdentityFallback = !prefs.identity.forbidden

  if (effectiveIdentity > effectiveBr && effectiveIdentity > effectiveGzip) {
    return { encoding: 'identity', allowIdentityFallback }
  }
  if (effectiveBr <= 0 && effectiveGzip <= 0) {
    return { encoding: 'identity', allowIdentityFallback }
  }
  return {
    encoding: effectiveBr >= effectiveGzip ? 'br' : 'gzip',
    allowIdentityFallback,
  }
}

/** Parses `Accept-Encoding` strictly for `br`, `gzip`, and `identity`, honoring `q=0` and ignoring `*`. */
export function negotiateEncoding(acceptEncoding: string | string[] | undefined): ContentEncoding {
  return negotiateEncodingPreference(acceptEncoding).encoding
}

/**
 * Opens a regular file without following symlinks and returns both the open handle
 * and its bigint `fstat`. Callers must close `handle` in a `finally` block.
 * Performs an `lstat` + `(dev, ino)` identity check so symlinks are rejected even
 * on platforms where `O_NOFOLLOW` is unavailable (e.g. Windows).
 */
export async function openRegularFileNoFollow(filePath: string): Promise<OpenedRegularFile | null> {
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  let handle: fsPromises.FileHandle | null = null
  try {
    const linkStat = await fsPromises.lstat(filePath, { bigint: true })
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) return null
    handle = await fsPromises.open(filePath, flags)
    const stat = await handle.stat({ bigint: true })
    if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      const toClose = handle
      handle = null
      await toClose.close().catch(() => undefined)
      return null
    }
    return { handle, stat }
  } catch {
    if (handle) await handle.close().catch(() => undefined)
    return null
  }
}

export async function readRegularFileNoFollow(filePath: string): Promise<Buffer | null> {
  const opened = await openRegularFileNoFollow(filePath)
  if (!opened) return null
  try {
    return await opened.handle.readFile()
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

export async function compressAssetBuffer(
  raw: Buffer,
  encoding: ContentEncoding,
  options?: CompressAssetOptions
): Promise<EncodedStaticAsset> {
  const allowIdentityFallback = options?.allowIdentityFallback ?? true
  if (encoding === 'identity' || (allowIdentityFallback && raw.byteLength < MIN_COMPRESS_BYTES)) {
    return { body: raw, encoding: 'identity' }
  }
  const compressed = await new Promise<Buffer>((resolve, reject) => {
    const onDone = (err: Error | null, result: Buffer): void => {
      if (err) reject(err)
      else resolve(result)
    }
    if (encoding === 'br') {
      zlib.brotliCompress(
        raw,
        {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
          },
        },
        onDone
      )
    } else {
      zlib.gzip(raw, { level: 6 }, onDone)
    }
  })
  if (allowIdentityFallback && compressed.byteLength >= raw.byteLength) {
    return { body: raw, encoding: 'identity' }
  }
  return { body: compressed, encoding }
}

export function isResponseClosed(response: ServerResponse): boolean {
  return Boolean(response.destroyed || response.writableEnded || response.headersSent)
}

export function writeNotAcceptableEncoding(response: ServerResponse): void {
  if (isResponseClosed(response)) return
  response.writeHead(406, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    vary: 'Accept-Encoding',
  })
  response.end(JSON.stringify({ error: 'not_acceptable' }))
}

export function writeStaticAssetResponse(
  response: ServerResponse,
  params: {
    readonly body: Buffer
    readonly contentType: string
    readonly csp: string
    readonly cacheControl: string
    readonly encoding: ContentEncoding
    readonly compressible: boolean
    readonly extraHeaders?: Readonly<Record<string, string>>
  }
): void {
  if (isResponseClosed(response)) return
  const headers: Record<string, string> = {
    'content-type': params.contentType,
    'content-security-policy': params.csp,
    'cache-control': params.cacheControl,
    'x-content-type-options': 'nosniff',
    'content-length': String(params.body.byteLength),
    ...params.extraHeaders,
  }
  if (params.compressible) headers.vary = 'Accept-Encoding'
  if (params.encoding !== 'identity') headers['content-encoding'] = params.encoding
  response.writeHead(200, headers)
  response.end(params.body)
}
