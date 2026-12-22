import http from 'node:http'
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'

const shellDir = mkdtempSync(path.join(tmpdir(), 'openpi-shell-'))
writeFileSync(path.join(shellDir, 'index.html'), '<!doctype html><title>OpenPi</title>')
writeFileSync(path.join(shellDir, 'app.js'), 'console.log(1)')
writeFileSync(path.join(shellDir, 'app.css'), 'body{}')

let db: SqliteDatabase
let auth: RemoteAuth
let running: RunningRemoteServer
let base: string

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  auth = new RemoteAuth(await RemoteDeviceStore.open(db))
  running = await startRemoteServer({
    auth,
    handlers: {},
    port: 0,
    host: '127.0.0.1',
    shellDir,
  })
  base = `http://127.0.0.1:${running.port}`
})

afterEach(async () => {
  await running.stop()
  await db.close()
})

afterAll(() => {
  rmSync(shellDir, { recursive: true, force: true })
})

function rawGet(
  url: string,
  acceptEncoding?: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      url,
      { headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {} },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        )
      }
    )
    req.on('error', reject)
  })
}

describe('pwa shell serving', () => {
  it('serves the fixed files with content types and a strict CSP', async () => {
    const html = await fetch(`${base}/`)
    expect(html.status).toBe(200)
    expect(html.headers.get('content-type')).toContain('text/html')
    expect(html.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(await html.text()).toContain('<title>OpenPi</title>')

    const js = await fetch(`${base}/app.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get('content-type')).toContain('text/javascript')

    const css = await fetch(`${base}/app.css`)
    expect(css.status).toBe(200)
    expect(css.headers.get('content-type')).toContain('text/css')
  })

  it('answers 404 shell_not_built when the output directory is absent', async () => {
    await running.stop()
    running = await startRemoteServer({
      auth,
      handlers: {},
      port: 0,
      host: '127.0.0.1',
      shellDir: path.join(shellDir, 'missing'),
    })
    base = `http://127.0.0.1:${running.port}`
    const response = await fetch(`${base}/`)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'shell_not_built' })
  })

  it('never serves a path outside the three fixed routes', async () => {
    for (const attempt of [
      '/index.html',
      '/..%2f..%2fetc%2fpasswd',
      '/app.js.map',
      '/api',
      '//',
      '/app.js/',
      '//app.js',
    ]) {
      const response = await fetch(`${base}${attempt}`)
      expect(response.status).toBe(501)
    }
  })

  it('compresses large app.js with br/gzip, invalidates cache on rebuild, and rejects symlinks', async () => {
    const appJsPath = path.join(shellDir, 'app.js')
    const v1 = 'console.log("openpi pwa v1 payload");\n'.repeat(120)
    const v2 = 'console.log("openpi pwa v2 updated longer payload");\n'.repeat(120)
    writeFileSync(appJsPath, v1)

    const br = await rawGet(`${base}/app.js`, 'br')
    expect(br.status).toBe(200)
    expect(br.headers['content-encoding']).toBe('br')
    expect(br.headers.vary).toBe('Accept-Encoding')
    expect(br.headers['content-length']).toBe(String(br.body.byteLength))
    expect(zlib.brotliDecompressSync(br.body).toString('utf8')).toBe(v1)

    const gz = await rawGet(`${base}/app.js`, 'br;q=0, gzip')
    expect(gz.status).toBe(200)
    expect(gz.headers['content-encoding']).toBe('gzip')
    expect(zlib.gunzipSync(gz.body).toString('utf8')).toBe(v1)

    const idPref = await rawGet(`${base}/app.js`, 'identity;q=1, gzip;q=0.1')
    expect(idPref.status).toBe(200)
    expect(idPref.headers['content-encoding']).toBeUndefined()

    const rejected = await rawGet(`${base}/app.js`, 'identity;q=0')
    expect(rejected.status).toBe(406)
    expect(rejected.headers.vary).toBe('Accept-Encoding')

    const strictBr = await rawGet(`${base}/app.js`, 'br, identity;q=0')
    expect(strictBr.status).toBe(200)
    expect(strictBr.headers['content-encoding']).toBe('br')
    expect(zlib.brotliDecompressSync(strictBr.body).toString('utf8')).toBe(v1)

    const tinyCss = await rawGet(`${base}/app.css`, 'gzip, identity;q=0')
    expect(tinyCss.status).toBe(200)
    expect(tinyCss.headers['content-encoding']).toBe('gzip')
    expect(zlib.gunzipSync(tinyCss.body).toString('utf8')).toBe('body{}')
    const tinyCssNormal = await rawGet(`${base}/app.css`, 'gzip')
    expect(tinyCssNormal.status).toBe(200)
    expect(tinyCssNormal.headers['content-encoding']).toBeUndefined()

    writeFileSync(appJsPath, v2)
    const updated = await rawGet(`${base}/app.js`, 'br')
    expect(updated.status).toBe(200)
    expect(zlib.brotliDecompressSync(updated.body).toString('utf8')).toBe(v2)

    const outside = mkdtempSync(path.join(tmpdir(), 'openpi-shell-out-'))
    try {
      const secret = path.join(outside, 'secret.js')
      writeFileSync(secret, 'SECRET')
      unlinkSync(appJsPath)
      symlinkSync(secret, appJsPath)
      const blocked = await rawGet(`${base}/app.js`, 'br')
      expect(blocked.status).toBe(404)
      expect(JSON.parse(blocked.body.toString('utf8'))).toEqual({ error: 'shell_not_built' })
    } finally {
      unlinkSync(appJsPath)
      rmSync(outside, { recursive: true, force: true })
      writeFileSync(appJsPath, 'console.log(1)')
    }
  })
})
