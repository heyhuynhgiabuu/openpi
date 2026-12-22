import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildWebUiManifest, serveWebUiRequest, WEB_UI_CSP } from '../daemon/webUi'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeFakeRequest(acceptEncoding?: string): IncomingMessage {
  // SAFETY: fake request exposes only `headers` for `serveWebUiRequest`.
  return {
    headers: acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding },
  } as unknown as IncomingMessage
}

function makeFakeResponse(options?: { destroyed?: boolean }): {
  res: ServerResponse
  status: () => number
  headers: () => Record<string, string>
  rawBody: () => Buffer
  body: () => string
  markDestroyed: () => void
} {
  let code = 0
  let hdrs: Record<string, string> = {}
  let data: Buffer = Buffer.alloc(0)
  const res = {
    destroyed: options?.destroyed ?? false,
    writableEnded: false,
    headersSent: false,
    writeHead(statusCode: number, headers: Record<string, string>) {
      code = statusCode
      hdrs = headers
      res.headersSent = true
    },
    end(chunk: Buffer | string) {
      data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      res.writableEnded = true
    },
  }
  return {
    // SAFETY: fake response implements only the fields/methods `serveWebUiRequest` inspects/calls.
    res: res as unknown as ServerResponse,
    status: () => code,
    headers: () => hdrs,
    rawBody: () => data,
    body: () => data.toString('utf8'),
    markDestroyed: () => {
      res.destroyed = true
    },
  }
}

describe('daemon/webUi startup-manifest static server', () => {
  it('serves indexed assets with proper cache headers and hardened CSP while skipping symlinks and disallowed extensions', async () => {
    const root = makeTempDir('openpi-webui-')
    const outside = makeTempDir('openpi-webui-outside-')
    const secretFile = path.join(outside, 'secret.js')
    writeFileSync(secretFile, 'SECRET')
    writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>Coca</title>')
    writeFileSync(path.join(root, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(path.join(root, 'manifest.webmanifest'), '{"name":"Coca"}')
    const assetsDir = path.join(root, 'assets')
    mkdirSync(assetsDir)
    writeFileSync(path.join(assetsDir, 'app-123.js'), 'console.log(1)')
    writeFileSync(path.join(assetsDir, 'theme.css'), 'body{}')
    writeFileSync(path.join(assetsDir, 'icon.svg'), '<svg/>')
    writeFileSync(path.join(assetsDir, 'font.woff2'), 'woff'.repeat(400))
    writeFileSync(path.join(assetsDir, 'onig.wasm'), 'wasm')
    writeFileSync(path.join(assetsDir, 'evil.html'), '<script>xss()</script>')
    writeFileSync(path.join(assetsDir, 'map.js.map'), '{}')
    symlinkSync(secretFile, path.join(assetsDir, 'link.js'))

    const manifest = buildWebUiManifest(root)
    expect(manifest).not.toBeNull()
    if (!manifest) return

    const indexResp = makeFakeResponse()
    expect(await serveWebUiRequest(manifest, '/', indexResp.res, makeFakeRequest('br'))).toBe(true)
    expect(indexResp.status()).toBe(200)
    expect(indexResp.headers()['cache-control']).toBe('no-store')
    expect(indexResp.headers()['x-content-type-options']).toBe('nosniff')
    expect(indexResp.headers()['content-security-policy']).toBe(WEB_UI_CSP)
    expect(indexResp.headers().vary).toBe('Accept-Encoding')
    expect(indexResp.headers()['content-encoding']).toBeUndefined()
    expect(indexResp.headers()['content-length']).toBe(String(indexResp.rawBody().byteLength))
    expect(WEB_UI_CSP).toContain("connect-src 'self'")
    expect(WEB_UI_CSP).toContain("frame-src 'self'")
    expect(WEB_UI_CSP).toContain("manifest-src 'self'")
    expect(WEB_UI_CSP).toContain("frame-ancestors 'none'")
    expect(WEB_UI_CSP).not.toContain('ws:')
    expect(WEB_UI_CSP).not.toContain('wss:')
    expect(indexResp.body()).toContain('Coca')

    const faviconResp = makeFakeResponse()
    expect(await serveWebUiRequest(manifest, '/favicon.svg', faviconResp.res)).toBe(true)
    expect(faviconResp.status()).toBe(200)
    expect(faviconResp.headers()['content-type']).toBe('image/svg+xml; charset=utf-8')

    const manifestResp = makeFakeResponse()
    expect(await serveWebUiRequest(manifest, '/manifest.webmanifest', manifestResp.res)).toBe(true)
    expect(manifestResp.status()).toBe(200)
    expect(manifestResp.headers()['content-type']).toBe('application/manifest+json; charset=utf-8')

    // Non-immutable index.html is never cached across updates.
    writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>Updated</title>')
    const indexResp2 = makeFakeResponse()
    expect(await serveWebUiRequest(manifest, '/', indexResp2.res)).toBe(true)
    expect(indexResp2.body()).toContain('Updated')

    const jsResp = makeFakeResponse()
    expect(
      await serveWebUiRequest(manifest, '/assets/app-123.js', jsResp.res, makeFakeRequest('br'))
    ).toBe(true)
    expect(jsResp.headers()['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(jsResp.headers()['content-type']).toBe('text/javascript; charset=utf-8')
    expect(jsResp.headers().vary).toBe('Accept-Encoding')
    expect(jsResp.headers()['content-encoding']).toBeUndefined()
    // Small immutable assets still hit LRU cache when requested with `br`.
    unlinkSync(path.join(assetsDir, 'app-123.js'))
    const jsCachedResp = makeFakeResponse()
    expect(
      await serveWebUiRequest(
        manifest,
        '/assets/app-123.js',
        jsCachedResp.res,
        makeFakeRequest('br')
      )
    ).toBe(true)
    expect(jsCachedResp.body()).toBe('console.log(1)')

    const fontResp = makeFakeResponse()
    expect(
      await serveWebUiRequest(manifest, '/assets/font.woff2', fontResp.res, makeFakeRequest('br'))
    ).toBe(true)
    expect(fontResp.headers()['content-encoding']).toBeUndefined()
    expect(fontResp.headers().vary).toBeUndefined()

    expect(manifest.assets.has('/assets/theme.css')).toBe(true)
    expect(manifest.assets.has('/assets/icon.svg')).toBe(true)
    expect(manifest.assets.has('/assets/font.woff2')).toBe(true)
    expect(manifest.assets.has('/assets/onig.wasm')).toBe(true)
    expect(manifest.assets.has('/assets/evil.html')).toBe(false)
    expect(manifest.assets.has('/assets/map.js.map')).toBe(false)
    expect(manifest.assets.has('/assets/link.js')).toBe(false)

    const traversal = makeFakeResponse()
    expect(await serveWebUiRequest(manifest, '/assets/../index.html', traversal.res)).toBe(false)
    expect(await serveWebUiRequest(manifest, '/assets/%2e%2e/index.html', traversal.res)).toBe(
      false
    )
    expect(await serveWebUiRequest(manifest, '/assets/link.js', traversal.res)).toBe(false)
  })

  it('compresses large assets with br/gzip, deduplicates concurrent work, survives destroyed client, and rejects swapped symlinks', async () => {
    const root = makeTempDir('openpi-webui-zip-')
    const outside = makeTempDir('openpi-webui-zip-out-')
    const secretFile = path.join(outside, 'secret.js')
    writeFileSync(secretFile, 'SECRET')
    writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>Coca</title>')
    writeFileSync(path.join(root, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(path.join(root, 'manifest.webmanifest'), '{"name":"Coca"}')
    const assetsDir = path.join(root, 'assets')
    mkdirSync(assetsDir)
    const jsPayload = 'export const openpi = "compressed bundle content";\n'.repeat(120)
    const jsPath = path.join(assetsDir, 'bundle-abc.js')
    writeFileSync(jsPath, jsPayload)

    const manifest = buildWebUiManifest(root)
    expect(manifest).not.toBeNull()
    if (!manifest) return

    const brSpy = vi.spyOn(zlib, 'brotliCompress')
    const r1 = makeFakeResponse()
    const r2 = makeFakeResponse()
    const p1 = serveWebUiRequest(manifest, '/assets/bundle-abc.js', r1.res, makeFakeRequest('br'))
    const p2 = serveWebUiRequest(manifest, '/assets/bundle-abc.js', r2.res, makeFakeRequest('br'))
    r1.markDestroyed()
    const [ok1, ok2] = await Promise.all([p1, p2])
    expect(ok1).toBe(true)
    expect(ok2).toBe(true)
    expect(r1.status()).toBe(0)
    expect(r2.status()).toBe(200)
    expect(r2.headers()['content-encoding']).toBe('br')
    expect(r2.headers().vary).toBe('Accept-Encoding')
    expect(r2.headers()['content-length']).toBe(String(r2.rawBody().byteLength))
    expect(zlib.brotliDecompressSync(r2.rawBody()).toString('utf8')).toBe(jsPayload)
    expect(brSpy).toHaveBeenCalledTimes(1)

    const serve = async (m: NonNullable<typeof manifest>, route: string, ae?: string) => {
      const resp = makeFakeResponse()
      const served = await serveWebUiRequest(m, route, resp.res, makeFakeRequest(ae))
      return { served, resp }
    }

    const gz = await serve(manifest, '/assets/bundle-abc.js', 'br;q=0, gzip')
    expect(gz.served).toBe(true)
    expect(gz.resp.headers()['content-encoding']).toBe('gzip')
    expect(zlib.gunzipSync(gz.resp.rawBody()).toString('utf8')).toBe(jsPayload)

    // Strict `br, identity;q=0` reuses the already-cached `br` entry without recompressing.
    const strictBr = await serve(manifest, '/assets/bundle-abc.js', 'br, identity;q=0')
    expect(strictBr.served).toBe(true)
    expect(strictBr.resp.status()).toBe(200)
    expect(strictBr.resp.headers()['content-encoding']).toBe('br')
    expect(brSpy).toHaveBeenCalledTimes(1)

    // Explicit `identity;q=1` beats lower-q compression; `identity;q=0` alone returns 406.
    const idResp = await serve(manifest, '/assets/bundle-abc.js', 'identity;q=1, gzip;q=0.1')
    expect(idResp.served).toBe(true)
    expect(idResp.resp.status()).toBe(200)
    expect(idResp.resp.headers()['content-encoding']).toBeUndefined()

    const rejected = await serve(manifest, '/assets/bundle-abc.js', 'identity;q=0')
    expect(rejected.served).toBe(true)
    expect(rejected.resp.status()).toBe(406)
    expect(rejected.resp.headers().vary).toBe('Accept-Encoding')

    // Small immutable asset caches strict gzip separately without poisoning normal `gzip` requests.
    const tinyPayload = 'export const n = 1;'
    writeFileSync(path.join(assetsDir, 'tiny.js'), tinyPayload)
    const manifestSmall = buildWebUiManifest(root)
    expect(manifestSmall).not.toBeNull()
    if (!manifestSmall) return
    const gzSpy = vi.spyOn(zlib, 'gzip')
    expect(
      (await serve(manifestSmall, '/assets/tiny.js', 'gzip')).resp.headers()['content-encoding']
    ).toBeUndefined()
    const [strictTiny1, strictTiny2] = await Promise.all([
      serve(manifestSmall, '/assets/tiny.js', 'gzip, identity;q=0'),
      serve(manifestSmall, '/assets/tiny.js', 'gzip, identity;q=0'),
    ])
    expect(strictTiny1.resp.headers()['content-encoding']).toBe('gzip')
    expect(strictTiny2.resp.headers()['content-encoding']).toBe('gzip')
    expect(zlib.gunzipSync(strictTiny1.resp.rawBody()).toString('utf8')).toBe(tinyPayload)
    expect(gzSpy).toHaveBeenCalledTimes(1)
    expect(
      (await serve(manifestSmall, '/assets/tiny.js', 'gzip')).resp.headers()['content-encoding']
    ).toBeUndefined()

    // Swapping an uncached asset for a symlink after manifest build is rejected via O_NOFOLLOW.
    const swappedPath = path.join(assetsDir, 'swapped.js')
    writeFileSync(swappedPath, 'safe')
    const manifest2 = buildWebUiManifest(root)
    expect(manifest2).not.toBeNull()
    if (!manifest2) return
    unlinkSync(swappedPath)
    symlinkSync(secretFile, swappedPath)
    const swappedResp = makeFakeResponse()
    expect(await serveWebUiRequest(manifest2, '/assets/swapped.js', swappedResp.res)).toBe(false)
    expect(swappedResp.status()).toBe(0)
  })

  it('evicts oldest immutable cache entries when exceeding maxCacheBytes', async () => {
    const root = makeTempDir('openpi-webui-lru-')
    writeFileSync(path.join(root, 'index.html'), '<!doctype html>')
    const assetsDir = path.join(root, 'assets')
    mkdirSync(assetsDir)
    writeFileSync(path.join(assetsDir, 'a.js'), 'a'.repeat(1200))
    writeFileSync(path.join(assetsDir, 'b.js'), 'b'.repeat(1200))
    const manifest = buildWebUiManifest(root, { maxCacheBytes: 1500, maxCacheEntryBytes: 1500 })
    expect(manifest).not.toBeNull()
    if (!manifest) return

    await serveWebUiRequest(manifest, '/assets/a.js', makeFakeResponse().res)
    await serveWebUiRequest(manifest, '/assets/b.js', makeFakeResponse().res)
    // `a.js` was evicted by `b.js`; deleting it verifies it is no longer served from cache.
    unlinkSync(path.join(assetsDir, 'a.js'))
    expect(await serveWebUiRequest(manifest, '/assets/a.js', makeFakeResponse().res)).toBe(false)
    expect(await serveWebUiRequest(manifest, '/assets/b.js', makeFakeResponse().res)).toBe(true)
  })

  it('rejects a symlinked webUiDir root', () => {
    const target = makeTempDir('openpi-webui-target-')
    writeFileSync(path.join(target, 'index.html'), '<html></html>')
    const linkParent = makeTempDir('openpi-webui-link-')
    const linkPath = path.join(linkParent, 'renderer')
    symlinkSync(target, linkPath)
    expect(buildWebUiManifest(linkPath)).toBeNull()
  })
})
