/**
 * remote/shell — static PWA shell serving for the remote server.
 *
 * Three fixed files, fixed names (`/`, `/app.js`, `/app.css`): the request
 * path is never used to build a filesystem path, so there is no traversal
 * surface at all. The shell is public (no secrets compiled in; every data
 * route stays bearer-gated). Responses carry a strict CSP and no-store.
 */

import type { BigIntStats } from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  MIN_COMPRESS_BYTES,
  compressAssetBuffer,
  isResponseClosed,
  negotiateEncodingPreference,
  openRegularFileNoFollow,
  writeNotAcceptableEncoding,
  writeStaticAssetResponse,
  type EncodedStaticAsset,
} from './staticAsset'

const SHELL_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
} as const

export type ShellRoute = keyof typeof SHELL_FILES

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
  "img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"

const MAX_SHELL_CACHE_ENTRIES = 15

interface ShellCacheEntry {
  readonly dev: bigint
  readonly ino: bigint
  readonly size: bigint
  readonly mtimeNs: bigint
  readonly encoded: EncodedStaticAsset
}

const shellCache = new Map<string, ShellCacheEntry>()
const shellInFlight = new Map<string, Promise<EncodedStaticAsset | null>>()

function setShellCacheEntry(key: string, entry: ShellCacheEntry): void {
  shellCache.delete(key)
  while (shellCache.size >= MAX_SHELL_CACHE_ENTRIES) {
    const oldest = shellCache.keys().next().value
    if (oldest === undefined) break
    shellCache.delete(oldest)
  }
  shellCache.set(key, entry)
}

function isShellEntryFresh(
  entry: ShellCacheEntry | undefined,
  stat: BigIntStats
): entry is ShellCacheEntry {
  return Boolean(
    entry &&
    entry.dev === stat.dev &&
    entry.ino === stat.ino &&
    entry.size === stat.size &&
    entry.mtimeNs === stat.mtimeNs
  )
}

function sendShellNotBuilt(response: ServerResponse): void {
  if (isResponseClosed(response)) return
  response.writeHead(404, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify({ error: 'shell_not_built' }))
}

/** Serves one of the fixed shell files from `dir` asynchronously; 404 when not built. */
export async function serveShellFile(
  shellDir: string,
  route: ShellRoute,
  response: ServerResponse,
  request?: IncomingMessage
): Promise<void> {
  const spec = SHELL_FILES[route]
  // Slash variants ('//', '/app.js/') can reach the shell handler even though
  // they are not real routes; answer 501 instead of crashing to 500.
  if (!spec) {
    if (isResponseClosed(response)) return
    response.writeHead(501, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    response.end(JSON.stringify({ error: 'not_in_allowlist' }))
    return
  }
  const pref = negotiateEncodingPreference(request?.headers['accept-encoding'])
  const { encoding, allowIdentityFallback } = pref
  if (encoding === 'identity' && !allowIdentityFallback) {
    writeNotAcceptableEncoding(response)
    return
  }
  const fullPath = path.resolve(shellDir, spec.file)
  const opened = await openRegularFileNoFollow(fullPath)
  if (!opened) {
    sendShellNotBuilt(response)
    return
  }
  const { handle, stat } = opened
  const baseKey = `${fullPath}\0${encoding}`
  const cacheKey = allowIdentityFallback ? baseKey : `${baseKey}\0strict`
  const baseCached = shellCache.get(baseKey)
  let hitKey = baseKey
  let cached: ShellCacheEntry | undefined
  if (
    isShellEntryFresh(baseCached, stat) &&
    (allowIdentityFallback || baseCached.encoded.encoding === encoding)
  ) {
    cached = baseCached
  } else if (!allowIdentityFallback) {
    const strictCached = shellCache.get(cacheKey)
    if (isShellEntryFresh(strictCached, stat)) {
      hitKey = cacheKey
      cached = strictCached
    }
  }
  if (cached) {
    setShellCacheEntry(hitKey, cached)
    await handle.close().catch(() => undefined)
    writeStaticAssetResponse(response, {
      body: cached.encoded.body,
      contentType: spec.type,
      csp: CSP,
      cacheControl: 'no-store',
      encoding: cached.encoded.encoding,
      compressible: true,
    })
    return
  }

  const versionKey = `${cacheKey}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
  const pending = shellInFlight.get(versionKey)
  let work: Promise<EncodedStaticAsset | null>
  if (pending) {
    await handle.close().catch(() => undefined)
    work = pending
  } else {
    work = (async (): Promise<EncodedStaticAsset | null> => {
      try {
        const raw = await handle.readFile()
        const encoded = await compressAssetBuffer(raw, encoding, { allowIdentityFallback })
        const reusableByDefault =
          allowIdentityFallback ||
          (encoded.encoding === encoding &&
            raw.byteLength >= MIN_COMPRESS_BYTES &&
            encoded.body.byteLength < raw.byteLength)
        setShellCacheEntry(reusableByDefault ? baseKey : cacheKey, {
          dev: stat.dev,
          ino: stat.ino,
          size: stat.size,
          mtimeNs: stat.mtimeNs,
          encoded,
        })
        return encoded
      } catch {
        return null
      } finally {
        await handle.close().catch(() => undefined)
        shellInFlight.delete(versionKey)
      }
    })()
    shellInFlight.set(versionKey, work)
  }

  const encoded = await work
  if (!encoded) {
    sendShellNotBuilt(response)
    return
  }
  writeStaticAssetResponse(response, {
    body: encoded.body,
    contentType: spec.type,
    csp: CSP,
    cacheControl: 'no-store',
    encoding: encoded.encoding,
    compressible: true,
  })
}
