import fs from 'node:fs'
import path from 'node:path'
import type { ServerResponse } from 'node:http'

export interface WebUiAsset {
  readonly filePath: string
  readonly contentType: string
  readonly immutable: boolean
}

export interface WebUiManifest {
  readonly assets: ReadonlyMap<string, WebUiAsset>
  readonly rootDir: string
}

const ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/

const ASSET_MIME_TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

const TOP_LEVEL_FILES: ReadonlyArray<{
  route: string
  file: string
  contentType: string
}> = [
  { route: '/favicon.ico', file: 'favicon.ico', contentType: 'image/x-icon' },
  {
    route: '/manifest.webmanifest',
    file: 'manifest.webmanifest',
    contentType: 'application/manifest+json; charset=utf-8',
  },
]

export const WEB_UI_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; " +
  "connect-src 'self' ws: wss:; base-uri 'none'; frame-ancestors 'none'; " +
  "form-action 'none'; object-src 'none'"

function isRegularNonSymlink(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath)
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

function isDirNonSymlink(dirPath: string): boolean {
  try {
    const stat = fs.lstatSync(dirPath)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Walks `webUiDir` once at daemon startup into a frozen route -> file manifest.
 * Request handlers perform only `manifest.assets.get(pathname)` — never `path.join`
 * or `decodeURIComponent` on caller input.
 */
export function buildWebUiManifest(webUiDir: string): WebUiManifest | null {
  const rootDir = path.resolve(webUiDir)
  if (!isDirNonSymlink(rootDir)) return null
  const indexPath = path.join(rootDir, 'index.html')
  if (!isRegularNonSymlink(indexPath)) return null

  const assets = new Map<string, WebUiAsset>()
  const indexAsset: WebUiAsset = {
    filePath: indexPath,
    contentType: 'text/html; charset=utf-8',
    immutable: false,
  }
  assets.set('/', indexAsset)
  assets.set('/index.html', indexAsset)

  for (const entry of TOP_LEVEL_FILES) {
    const filePath = path.join(rootDir, entry.file)
    if (isRegularNonSymlink(filePath)) {
      assets.set(entry.route, {
        filePath,
        contentType: entry.contentType,
        immutable: false,
      })
    }
  }

  const assetsDir = path.join(rootDir, 'assets')
  if (isDirNonSymlink(assetsDir)) {
    for (const name of fs.readdirSync(assetsDir)) {
      if (!ASSET_NAME_RE.test(name) || name === '.' || name === '..') continue
      const ext = path.extname(name).toLowerCase()
      const contentType = ASSET_MIME_TYPES[ext]
      if (!contentType) continue
      const filePath = path.join(assetsDir, name)
      if (!isRegularNonSymlink(filePath)) continue
      assets.set(`/assets/${name}`, {
        filePath,
        contentType,
        immutable: true,
      })
    }
  }

  return { assets, rootDir }
}

/** Serves one pre-indexed asset from `manifest`; returns `false` when route is absent. */
export function serveWebUiRequest(
  manifest: WebUiManifest,
  pathname: string,
  response: ServerResponse
): boolean {
  const asset = manifest.assets.get(pathname)
  if (!asset) return false
  let body: Buffer
  try {
    body = fs.readFileSync(asset.filePath)
  } catch {
    return false
  }
  response.writeHead(200, {
    'content-type': asset.contentType,
    'content-security-policy': WEB_UI_CSP,
    'cache-control': asset.immutable ? 'public, max-age=31536000, immutable' : 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
  return true
}
