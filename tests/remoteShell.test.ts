import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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
})
