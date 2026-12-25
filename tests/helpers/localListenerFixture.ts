import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'

export function createLocalListenerFixture(bucket: string[]) {
  const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'c1e-d-')))
  const wsDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'c1e-w-')))
  const sockDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'c1e-s-')))
  fs.chmodSync(sockDir, 0o700)
  bucket.push(dataDir, wsDir, sockDir)
  const keyFile = path.join(dataDir, 'master.key')
  fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  return { dataDir, keyFile, wsDir, sockDir }
}

export function rawHttp(opts: {
  hostname?: string
  port?: number
  socketPath?: string
  path: string
  method?: string
  headers?: Record<string, string>
  body?: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        ...(opts.socketPath
          ? { socketPath: opts.socketPath }
          : { hostname: opts.hostname ?? '127.0.0.1', port: opts.port }),
        path: opts.path,
        method: opts.method ?? 'GET',
        headers: opts.headers,
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk.toString('utf8')))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      }
    )
    req.on('error', reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

export function rawWsUpgrade(
  port: number,
  reqPath: string,
  headers: Record<string, string>
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        ...headers,
      },
    })
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('upgrade', (_res, sock) => {
      sock.destroy()
      resolve(101)
    })
    req.on('error', reject)
    req.end()
  })
}
