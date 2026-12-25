import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  MIN_COMPRESS_BYTES,
  compressAssetBuffer,
  isResponseClosed,
  negotiateEncodingPreference,
  readRegularFileNoFollow,
  writeNotAcceptableEncoding,
  writeStaticAssetResponse,
  type EncodedStaticAsset,
  type EncodingPreference,
} from '../server/remote/staticAsset'

export interface WebUiAsset {
  readonly filePath: string
  readonly contentType: string
  readonly immutable: boolean
  readonly compressible: boolean
  readonly extraHeaders?: Readonly<Record<string, string>>
}

export interface WebUiManifest {
  readonly assets: ReadonlyMap<string, WebUiAsset>
  readonly rootDir: string
}

export interface WebUiManifestOptions {
  readonly maxCacheBytes?: number
  readonly maxCacheEntryBytes?: number
}

interface ManifestCacheState {
  readonly maxCacheBytes: number
  readonly maxCacheEntryBytes: number
  readonly cache: Map<string, EncodedStaticAsset>
  readonly inFlight: Map<string, Promise<EncodedStaticAsset | null>>
  cacheBytes: number
}

const DEFAULT_MAX_CACHE_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_CACHE_ENTRY_BYTES = 4 * 1024 * 1024
const manifestCaches = new WeakMap<WebUiManifest, ManifestCacheState>()

const ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/

const ASSET_SPECS: Readonly<Record<string, { contentType: string; compressible: boolean }>> = {
  '.js': { contentType: 'text/javascript; charset=utf-8', compressible: true },
  '.css': { contentType: 'text/css; charset=utf-8', compressible: true },
  '.svg': { contentType: 'image/svg+xml', compressible: true },
  '.woff2': { contentType: 'font/woff2', compressible: false },
  '.wasm': { contentType: 'application/wasm', compressible: true },
  '.png': { contentType: 'image/png', compressible: false },
  '.ico': { contentType: 'image/x-icon', compressible: false },
}

const TOP_LEVEL_FILES: ReadonlyArray<{
  route: string
  file: string
  contentType: string
  compressible: boolean
  extraHeaders?: Readonly<Record<string, string>>
}> = [
  { route: '/favicon.ico', file: 'favicon.ico', contentType: 'image/x-icon', compressible: false },
  {
    route: '/favicon.svg',
    file: 'favicon.svg',
    contentType: 'image/svg+xml; charset=utf-8',
    compressible: true,
  },
  {
    route: '/apple-touch-icon.png',
    file: 'apple-touch-icon.png',
    contentType: 'image/png',
    compressible: false,
  },
  { route: '/icon-192.png', file: 'icon-192.png', contentType: 'image/png', compressible: false },
  { route: '/icon-512.png', file: 'icon-512.png', contentType: 'image/png', compressible: false },
  {
    route: '/manifest.webmanifest',
    file: 'manifest.webmanifest',
    contentType: 'application/manifest+json; charset=utf-8',
    compressible: true,
  },
  {
    route: '/sw.js',
    file: 'sw.js',
    contentType: 'application/javascript; charset=utf-8',
    compressible: true,
    extraHeaders: { 'service-worker-allowed': '/' },
  },
]

export const WEB_UI_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; " +
  "connect-src 'self'; frame-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; " +
  "frame-ancestors 'none'; form-action 'none'; object-src 'none'"

function isPathKind(target: string, kind: 'file' | 'dir'): boolean {
  try {
    const stat = fs.lstatSync(target)
    return !stat.isSymbolicLink() && (kind === 'file' ? stat.isFile() : stat.isDirectory())
  } catch {
    return false
  }
}

function getCacheState(manifest: WebUiManifest): ManifestCacheState {
  const existing = manifestCaches.get(manifest)
  if (existing) return existing
  const created: ManifestCacheState = {
    maxCacheBytes: DEFAULT_MAX_CACHE_BYTES,
    maxCacheEntryBytes: DEFAULT_MAX_CACHE_ENTRY_BYTES,
    cache: new Map(),
    inFlight: new Map(),
    cacheBytes: 0,
  }
  manifestCaches.set(manifest, created)
  return created
}

function readCacheEntry(state: ManifestCacheState, key: string): EncodedStaticAsset | undefined {
  const hit = state.cache.get(key)
  if (!hit) return undefined
  state.cache.delete(key)
  state.cache.set(key, hit)
  return hit
}

function storeCacheEntry(state: ManifestCacheState, key: string, entry: EncodedStaticAsset): void {
  const size = entry.body.byteLength
  if (size > state.maxCacheEntryBytes || size > state.maxCacheBytes) return
  const previous = state.cache.get(key)
  if (previous) {
    state.cacheBytes -= previous.body.byteLength
    state.cache.delete(key)
  }
  while (state.cacheBytes + size > state.maxCacheBytes && state.cache.size > 0) {
    const oldestKey = state.cache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = state.cache.get(oldestKey)
    state.cache.delete(oldestKey)
    if (oldest) state.cacheBytes -= oldest.body.byteLength
  }
  state.cache.set(key, entry)
  state.cacheBytes += size
}

/**
 * Walks `webUiDir` once at daemon startup into a frozen route -> file manifest.
 * Request handlers perform only `manifest.assets.get(pathname)` — never `path.join`
 * or `decodeURIComponent` on caller input.
 */
export function buildWebUiManifest(
  webUiDir: string,
  options: WebUiManifestOptions = {}
): WebUiManifest | null {
  const rootDir = path.resolve(webUiDir)
  if (!isPathKind(rootDir, 'dir')) return null
  const indexPath = path.join(rootDir, 'index.html')
  if (!isPathKind(indexPath, 'file')) return null

  const assets = new Map<string, WebUiAsset>()
  const indexAsset: WebUiAsset = {
    filePath: indexPath,
    contentType: 'text/html; charset=utf-8',
    immutable: false,
    compressible: true,
  }
  assets.set('/', indexAsset)
  assets.set('/index.html', indexAsset)

  for (const entry of TOP_LEVEL_FILES) {
    const filePath = path.join(rootDir, entry.file)
    if (isPathKind(filePath, 'file')) {
      assets.set(entry.route, {
        filePath,
        contentType: entry.contentType,
        immutable: false,
        compressible: entry.compressible,
        extraHeaders: entry.extraHeaders,
      })
    }
  }

  const assetsDir = path.join(rootDir, 'assets')
  if (isPathKind(assetsDir, 'dir')) {
    for (const name of fs.readdirSync(assetsDir)) {
      if (!ASSET_NAME_RE.test(name) || name === '.' || name === '..') continue
      const ext = path.extname(name).toLowerCase()
      const spec = ASSET_SPECS[ext]
      if (!spec) continue
      const filePath = path.join(assetsDir, name)
      if (!isPathKind(filePath, 'file')) continue
      assets.set(`/assets/${name}`, {
        filePath,
        contentType: spec.contentType,
        immutable: true,
        compressible: spec.compressible,
      })
    }
  }

  const manifest: WebUiManifest = { assets, rootDir }
  manifestCaches.set(manifest, {
    maxCacheBytes: options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES,
    maxCacheEntryBytes: options.maxCacheEntryBytes ?? DEFAULT_MAX_CACHE_ENTRY_BYTES,
    cache: new Map(),
    inFlight: new Map(),
    cacheBytes: 0,
  })
  return manifest
}

async function loadEncodedAsset(
  manifest: WebUiManifest,
  pathname: string,
  asset: WebUiAsset,
  pref: EncodingPreference
): Promise<EncodedStaticAsset | null> {
  const compressOpts = { allowIdentityFallback: pref.allowIdentityFallback }
  if (!asset.immutable) {
    const raw = await readRegularFileNoFollow(asset.filePath)
    if (!raw) return null
    return compressAssetBuffer(raw, pref.encoding, compressOpts)
  }
  const state = getCacheState(manifest)
  const baseKey = `${pathname}\0${pref.encoding}`
  const baseCached = readCacheEntry(state, baseKey)
  if (baseCached && (pref.allowIdentityFallback || baseCached.encoding === pref.encoding)) {
    return baseCached
  }
  const key = pref.allowIdentityFallback ? baseKey : `${baseKey}\0strict`
  if (!pref.allowIdentityFallback) {
    const strictCached = readCacheEntry(state, key)
    if (strictCached) return strictCached
  }

  // Share compression work across concurrent cold requests without aborting on one client closing.
  const pending = state.inFlight.get(key)
  if (pending) return pending

  const work = (async (): Promise<EncodedStaticAsset | null> => {
    const raw = await readRegularFileNoFollow(asset.filePath)
    if (!raw) return null
    const encoded = await compressAssetBuffer(raw, pref.encoding, compressOpts)
    const reusableByDefault =
      pref.allowIdentityFallback ||
      (encoded.encoding === pref.encoding &&
        raw.byteLength >= MIN_COMPRESS_BYTES &&
        encoded.body.byteLength < raw.byteLength)
    storeCacheEntry(state, reusableByDefault ? baseKey : key, encoded)
    return encoded
  })().finally(() => {
    state.inFlight.delete(key)
  })
  state.inFlight.set(key, work)
  return work
}

/** Serves one pre-indexed asset asynchronously with safe compression; returns `false` if absent. */
export async function serveWebUiRequest(
  manifest: WebUiManifest,
  pathname: string,
  response: ServerResponse,
  request?: IncomingMessage
): Promise<boolean> {
  const asset = manifest.assets.get(pathname)
  if (!asset) return false
  // Pre-compressed binary assets (.woff2, .png, .ico) are always served unencoded.
  const pref: EncodingPreference = asset.compressible
    ? negotiateEncodingPreference(request?.headers['accept-encoding'])
    : { encoding: 'identity', allowIdentityFallback: true }
  if (asset.compressible && pref.encoding === 'identity' && !pref.allowIdentityFallback) {
    writeNotAcceptableEncoding(response)
    return true
  }
  const encoded = await loadEncodedAsset(manifest, pathname, asset, pref)
  if (!encoded) return false
  if (isResponseClosed(response)) return true
  writeStaticAssetResponse(response, {
    body: encoded.body,
    contentType: asset.contentType,
    csp: WEB_UI_CSP,
    cacheControl: asset.immutable ? 'public, max-age=31536000, immutable' : 'no-store',
    encoding: encoded.encoding,
    compressible: asset.compressible,
    extraHeaders: asset.extraHeaders,
  })
  return true
}
