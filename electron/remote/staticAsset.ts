import type { BigIntStats } from 'node:fs'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import zlib from 'node:zlib'

export const MIN_COMPRESS_BYTES = 1024
export const MAX_ACCEPT_ENCODING_CHARS = 512

export type ContentEncoding = 'br' | 'gzip' | 'identity'

export interface EncodedStaticAsset {
  readonly body: Buffer
  readonly encoding: ContentEncoding
}

export interface OpenedRegularFile {
  readonly handle: fsPromises.FileHandle
  readonly stat: BigIntStats
}

const Q_VALUE_RE = /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/

/** Parses `Accept-Encoding` strictly for `br` and `gzip`, honoring `q=0` and ignoring `*`. */
export function negotiateEncoding(acceptEncoding: string | string[] | undefined): ContentEncoding {
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : acceptEncoding
  if (!raw || raw.length > MAX_ACCEPT_ENCODING_CHARS) return 'identity'

  let brQ: number | null = null
  let gzipQ: number | null = null
  let brForbidden = false
  let gzipForbidden = false

  for (const part of raw.split(',')) {
    const segments = part.split(';')
    const token = (segments[0] ?? '').trim().toLowerCase()
    if (token !== 'br' && token !== 'gzip') continue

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

    if (token === 'br') {
      if (q === 0) {
        brForbidden = true
        brQ = 0
      } else if (!brForbidden) {
        brQ = brQ === null ? q : Math.max(brQ, q)
      }
    } else {
      if (q === 0) {
        gzipForbidden = true
        gzipQ = 0
      } else if (!gzipForbidden) {
        gzipQ = gzipQ === null ? q : Math.max(gzipQ, q)
      }
    }
  }

  const effectiveBr = !brForbidden && brQ !== null ? brQ : 0
  const effectiveGzip = !gzipForbidden && gzipQ !== null ? gzipQ : 0
  if (effectiveBr <= 0 && effectiveGzip <= 0) return 'identity'
  return effectiveBr >= effectiveGzip ? 'br' : 'gzip'
}

/**
 * Opens a regular file without following symlinks and returns both the open handle
 * and its bigint `fstat`. Callers must close `handle` in a `finally` block.
 */
export async function openRegularFileNoFollow(filePath: string): Promise<OpenedRegularFile | null> {
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  let handle: fsPromises.FileHandle | null = null
  try {
    handle = await fsPromises.open(filePath, flags)
    const stat = await handle.stat({ bigint: true })
    if (!stat.isFile()) {
      await handle.close()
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
  encoding: ContentEncoding
): Promise<EncodedStaticAsset> {
  if (encoding === 'identity' || raw.byteLength < MIN_COMPRESS_BYTES) {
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
  if (compressed.byteLength >= raw.byteLength) {
    return { body: raw, encoding: 'identity' }
  }
  return { body: compressed, encoding }
}

export function isResponseClosed(response: ServerResponse): boolean {
  return Boolean(response.destroyed || response.writableEnded || response.headersSent)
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
  }
): void {
  if (isResponseClosed(response)) return
  const headers: Record<string, string> = {
    'content-type': params.contentType,
    'content-security-policy': params.csp,
    'cache-control': params.cacheControl,
    'x-content-type-options': 'nosniff',
    'content-length': String(params.body.byteLength),
  }
  if (params.compressible) headers.vary = 'Accept-Encoding'
  if (params.encoding !== 'identity') headers['content-encoding'] = params.encoding
  response.writeHead(200, headers)
  response.end(params.body)
}
