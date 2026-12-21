import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildWebUiManifest, serveWebUiRequest, WEB_UI_CSP } from '../daemon/webUi'

const tempDirs: string[] = []

afterEach(() => {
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

function makeFakeResponse(): {
  res: ServerResponse
  status: () => number
  headers: () => Record<string, string>
  body: () => string
} {
  let code = 0
  let hdrs: Record<string, string> = {}
  let data = ''
  const res = {
    writeHead(statusCode: number, headers: Record<string, string>) {
      code = statusCode
      hdrs = headers
    },
    end(chunk: Buffer | string) {
      data = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk
    },
  }
  return {
    // SAFETY: fake response implements only `writeHead` and `end`, the two methods `serveWebUiRequest` calls.
    res: res as unknown as ServerResponse,
    status: () => code,
    headers: () => hdrs,
    body: () => data,
  }
}

describe('daemon/webUi startup-manifest static server', () => {
  it('serves indexed assets with proper cache headers and hardened CSP while skipping symlinks and disallowed extensions', () => {
    const root = makeTempDir('openpi-webui-')
    const outside = makeTempDir('openpi-webui-outside-')
    const secretFile = path.join(outside, 'secret.js')
    writeFileSync(secretFile, 'SECRET')
    writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>OpenPi</title>')
    const assetsDir = path.join(root, 'assets')
    mkdirSync(assetsDir)
    writeFileSync(path.join(assetsDir, 'app-123.js'), 'console.log(1)')
    writeFileSync(path.join(assetsDir, 'theme.css'), 'body{}')
    writeFileSync(path.join(assetsDir, 'icon.svg'), '<svg/>')
    writeFileSync(path.join(assetsDir, 'font.woff2'), 'woff')
    writeFileSync(path.join(assetsDir, 'onig.wasm'), 'wasm')
    writeFileSync(path.join(assetsDir, 'evil.html'), '<script>xss()</script>')
    writeFileSync(path.join(assetsDir, 'map.js.map'), '{}')
    symlinkSync(secretFile, path.join(assetsDir, 'link.js'))

    const manifest = buildWebUiManifest(root)
    expect(manifest).not.toBeNull()
    if (!manifest) return

    const indexResp = makeFakeResponse()
    expect(serveWebUiRequest(manifest, '/', indexResp.res)).toBe(true)
    expect(indexResp.status()).toBe(200)
    expect(indexResp.headers()['cache-control']).toBe('no-store')
    expect(indexResp.headers()['x-content-type-options']).toBe('nosniff')
    expect(indexResp.headers()['content-security-policy']).toBe(WEB_UI_CSP)
    expect(WEB_UI_CSP).toContain("connect-src 'self'")
    expect(WEB_UI_CSP).not.toContain('ws:')
    expect(WEB_UI_CSP).not.toContain('wss:')
    expect(indexResp.body()).toContain('OpenPi')

    const jsResp = makeFakeResponse()
    expect(serveWebUiRequest(manifest, '/assets/app-123.js', jsResp.res)).toBe(true)
    expect(jsResp.headers()['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(jsResp.headers()['content-type']).toBe('text/javascript; charset=utf-8')

    expect(manifest.assets.has('/assets/theme.css')).toBe(true)
    expect(manifest.assets.has('/assets/icon.svg')).toBe(true)
    expect(manifest.assets.has('/assets/font.woff2')).toBe(true)
    expect(manifest.assets.has('/assets/onig.wasm')).toBe(true)
    expect(manifest.assets.has('/assets/evil.html')).toBe(false)
    expect(manifest.assets.has('/assets/map.js.map')).toBe(false)
    expect(manifest.assets.has('/assets/link.js')).toBe(false)

    const traversal = makeFakeResponse()
    expect(serveWebUiRequest(manifest, '/assets/../index.html', traversal.res)).toBe(false)
    expect(serveWebUiRequest(manifest, '/assets/%2e%2e/index.html', traversal.res)).toBe(false)
    expect(serveWebUiRequest(manifest, '/assets/link.js', traversal.res)).toBe(false)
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
