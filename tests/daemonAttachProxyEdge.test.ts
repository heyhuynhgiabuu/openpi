import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startDaemonAttachProxy } from '../electron/services/daemonAttachProxy'

const cleanups: Array<() => Promise<void>> = []
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

function sendRawHttp(options: {
  port: number
  method?: string
  path: string
  headers?: Record<string, string>
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    req.end()
  })
}

describe('daemonAttachProxy edge cases', () => {
  it('closes client SSE stream immediately on mid-stream upstream disconnect and rejects backslash/DELETE bypasses', async () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('openpi-proxy-edge-')
    const socketPath = path.join(dir, 'daemon.sock')
    const seenCookies: Array<string | undefined> = []
    const upstream = http.createServer((req, res) => {
      seenCookies.push(req.headers.cookie)
      if (req.url === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write('data: first\n\n')
        setTimeout(() => req.socket.destroy(), 30)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => upstream.listen(socketPath, resolve))
    fs.chmodSync(socketPath, 0o600)
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          upstream.close(() => resolve())
          upstream.closeAllConnections()
        })
    )

    const proxy = await startDaemonAttachProxy(socketPath)
    cleanups.push(() => proxy.stop())
    const proxyCookie = `${proxy.proxyCookieName}=${proxy.proxySecret}`
    const base = { Host: `127.0.0.1:${proxy.port}`, Cookie: proxyCookie }

    const noCookie = await sendRawHttp({
      port: proxy.port,
      method: 'POST',
      path: '/api/pair',
      headers: { Host: `127.0.0.1:${proxy.port}`, Origin: proxy.origin },
    })
    expect(noCookie.status).toBe(403)
    expect(
      (
        await sendRawHttp({
          port: proxy.port,
          path: '/api/health',
          headers: { Host: `127.0.0.1:${proxy.port}` },
        })
      ).status
    ).toBe(403)
    for (const badCookie of [
      `${proxy.proxyCookieName}=wrong`,
      `${proxy.proxyCookieName}="${proxy.proxySecret}"`,
      `${proxy.proxyCookieName}=`,
    ]) {
      expect(
        (
          await sendRawHttp({
            port: proxy.port,
            path: '/api/health',
            headers: { Host: `127.0.0.1:${proxy.port}`, Cookie: badCookie },
          })
        ).status
      ).toBe(403)
    }
    expect(
      (
        await sendRawHttp({
          port: proxy.port,
          path: '/api/health',
          headers: {
            Host: `127.0.0.1:${proxy.port}`,
            Cookie: `${proxy.proxyCookieName}=shadow; ${proxyCookie}`,
          },
        })
      ).status
    ).toBe(200)
    expect(seenCookies[seenCookies.length - 1]).toBeUndefined()

    const backslash = await sendRawHttp({
      port: proxy.port,
      path: '/\\evil.com/api/health',
      headers: base,
    })
    expect(backslash.status).toBe(400)

    const deleteNoOrigin = await sendRawHttp({
      port: proxy.port,
      method: 'DELETE',
      path: '/api/items/1',
      headers: base,
    })
    expect(deleteNoOrigin.status).toBe(403)

    const deleteSameOrigin = await sendRawHttp({
      port: proxy.port,
      method: 'DELETE',
      path: '/api/items/1',
      headers: { ...base, 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(deleteSameOrigin.status).toBe(200)

    const streamOutcome = await new Promise<'closed' | 'error' | 'timeout'>((resolve) => {
      const timer = setTimeout(() => {
        req.destroy()
        resolve('timeout')
      }, 1000)
      const done = (kind: 'closed' | 'error') => {
        clearTimeout(timer)
        resolve(kind)
      }
      const req = http.get(
        {
          host: '127.0.0.1',
          port: proxy.port,
          path: '/api/events',
          headers: base,
        },
        (res) => {
          res.resume()
          res.once('aborted', () => done('closed'))
          res.once('error', () => done('error'))
          res.once('close', () => done('closed'))
        }
      )
      req.once('error', () => done('error'))
    })
    expect(streamOutcome).not.toBe('timeout')
  })
})
