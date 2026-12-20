import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { addressPort, closeServer } from './webToolsOpenAiStub'

export type ProxyConnectMode = 'tunnel' | 'coalesce-non-tls' | 'trickle-connect'
export type SearxngMode = 'ok' | 'redirect'

const SCRUB_ENV = new Set([
  'PI_CODING_AGENT_DIR',
  'OPENPI_AGENT_DIR',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'HIVE_API_KEY',
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
])

export function buildCleanWebToolsEnv(overrides: Record<string, string>): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !SCRUB_ENV.has(entry[0])
    )
  )
  return { ...base, ...overrides }
}

export interface RecordedSearxngRequest {
  query: string
  authorization: string | null
}

export function createEphemeralTlsCerts(
  dir: string,
  hostname: string
): { caPath: string; key: Buffer; cert: Buffer } {
  const cfgPath = path.join(dir, 'san.cnf')
  const caKey = path.join(dir, 'ca.key')
  const caPath = path.join(dir, 'ca.pem')
  const srvKey = path.join(dir, 'srv.key')
  const srvCsr = path.join(dir, 'srv.csr')
  const srvCert = path.join(dir, 'srv.pem')
  fs.writeFileSync(
    cfgPath,
    `[req]\ndistinguished_name=dn\nreq_extensions=v3_req\n[dn]\nCN=${hostname}\n[v3_req]\nsubjectAltName=DNS:${hostname}\n`
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      caKey,
      '-out',
      caPath,
      '-subj',
      '/CN=OpenPi-E2E-CA',
      '-days',
      '1',
    ],
    { stdio: 'ignore' }
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      srvKey,
      '-out',
      srvCsr,
      '-subj',
      `/CN=${hostname}`,
      '-config',
      cfgPath,
    ],
    { stdio: 'ignore' }
  )
  execFileSync(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      srvCsr,
      '-CA',
      caPath,
      '-CAkey',
      caKey,
      '-CAcreateserial',
      '-out',
      srvCert,
      '-days',
      '1',
      '-extensions',
      'v3_req',
      '-extfile',
      cfgPath,
    ],
    { stdio: 'ignore' }
  )
  return { caPath, key: fs.readFileSync(srvKey), cert: fs.readFileSync(srvCert) }
}

export async function startTlsConnectProxyAndTarget(dir: string, hostname: string) {
  const certs = createEphemeralTlsCerts(dir, hostname)
  const connectAuthorities: string[] = []
  let mode: ProxyConnectMode = 'tunnel'
  let targetHits = 0
  let closedClientSockets = 0
  const intervals = new Set<ReturnType<typeof setInterval>>()
  const activeSockets = new Set<net.Socket>()
  const trackSocket = (sock: net.Socket): void => {
    activeSockets.add(sock)
    sock.once('close', () => activeSockets.delete(sock))
  }

  const html =
    '<!doctype html><html><body><h1>TLS_DOCS_HEADING</h1><p>Verified over real HTTPS proxy</p><script>window.evil=1</script></body></html>'
  const gzipped = zlib.gzipSync(Buffer.from(html, 'utf8'))
  const tlsServer = tls.createServer({ key: certs.key, cert: certs.cert }, (socket) => {
    trackSocket(socket)
    socket.on('error', () => undefined)
    socket.once('data', () => {
      targetHits += 1
      const head = [
        'HTTP/1.1 200 OK',
        'Content-Type: text/html; charset=utf-8',
        'Content-Encoding: gzip',
        `Content-Length: ${gzipped.length}`,
        'Connection: close',
        '',
        '',
      ].join('\r\n')
      socket.write(head)
      socket.end(gzipped)
    })
  })
  await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve))
  const tlsPort = addressPort(tlsServer)

  const proxyServer = net.createServer((client) => {
    trackSocket(client)
    client.once('close', () => {
      closedClientSockets += 1
    })
    client.on('error', () => undefined)
    let buf = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      const end = buf.indexOf('\r\n\r\n')
      if (end === -1) return
      client.off('data', onData)
      const firstLine = buf.subarray(0, end).toString('latin1').split('\r\n', 1)[0] ?? ''
      const authority = firstLine.split(' ')[1] ?? ''
      connectAuthorities.push(authority)
      if (mode === 'coalesce-non-tls') {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\nNOT_A_TLS_RECORD_PAYLOAD')
        return
      }
      if (mode === 'trickle-connect') {
        if (!client.destroyed) client.write('HTTP/1.1 200 ')
        const iv = setInterval(() => {
          if (client.destroyed || client.writableEnded) {
            clearInterval(iv)
            intervals.delete(iv)
            return
          }
          client.write('X')
        }, 50)
        intervals.add(iv)
        client.once('close', () => {
          clearInterval(iv)
          intervals.delete(iv)
        })
        return
      }
      if (authority !== `${hostname}:443`) {
        client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        client.destroy()
        return
      }
      const upstream = net.connect({ host: '127.0.0.1', port: tlsPort }, () => {
        if (client.destroyed) {
          upstream.destroy()
          return
        }
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        client.pipe(upstream)
        upstream.pipe(client)
      })
      trackSocket(upstream)
      upstream.on('error', () => client.destroy())
      client.on('close', () => upstream.destroy())
    }
    client.on('data', onData)
  })
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
  const proxyPort = addressPort(proxyServer)

  return {
    proxyUrl: `http://127.0.0.1:${proxyPort}`,
    caPath: certs.caPath,
    connectAuthorities,
    getTargetHits: () => targetHits,
    getClosedClientSockets: () => closedClientSockets,
    setMode: (next: ProxyConnectMode) => {
      mode = next
    },
    close: async () => {
      for (const iv of intervals) clearInterval(iv)
      intervals.clear()
      for (const sock of activeSockets) sock.destroy()
      activeSockets.clear()
      await Promise.allSettled([closeServer(proxyServer), closeServer(tlsServer)])
    },
  }
}

export async function startLocalSearxngStub() {
  const requests: RecordedSearxngRequest[] = []
  let mode: SearxngMode = 'ok'
  let stolenHits = 0
  let port = 0

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    if (reqUrl.pathname === '/stolen-redirect') {
      stolenHits += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ leaked: true }))
      return
    }
    if (reqUrl.pathname === '/search') {
      requests.push({
        query: reqUrl.searchParams.get('q') ?? '',
        authorization:
          typeof req.headers.authorization === 'string' ? req.headers.authorization : null,
      })
      if (mode === 'redirect') {
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/stolen-redirect` })
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          results: [
            {
              title: 'SEARX_E2E_TITLE',
              url: 'https://docs.e2e.test/result',
              content: 'Verified via Electron safeStorage',
            },
          ],
        })
      )
      return
    }
    res.writeHead(404).end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = addressPort(server)
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    getStolenHits: () => stolenHits,
    setMode: (next: SearxngMode) => {
      mode = next
    },
    close: () => closeServer(server),
  }
}
