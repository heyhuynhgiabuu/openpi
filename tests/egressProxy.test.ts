import type http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EgressSsrfError, resolveAndValidatePublicHost } from '../electron/services/egressIpGuard'
import type { PermissionRule } from '../src/lib/permissionTypes'
import {
  authHeader,
  closeServer,
  listenHttp,
  sendRawProxyRequest,
  startProxy,
} from './helpers/egressProxyTestHelpers'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn) await fn().catch(() => undefined)
  }
})

describe('egressProxy loopback HTTP & CONNECT enforcement', () => {
  it('returns 407 Proxy Authentication Required when credentials are missing or invalid', async () => {
    const { port } = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
    })

    const httpNoAuth = await sendRawProxyRequest(
      port,
      'GET http://registry.npmjs.org/pkg HTTP/1.1\r\nHost: registry.npmjs.org\r\nConnection: close\r\n\r\n'
    )
    expect(httpNoAuth.statusCode).toBe(407)
    expect(httpNoAuth.headers['proxy-authenticate']).toBe('Basic realm="openpi"')

    const connectBadAuth = await sendRawProxyRequest(
      port,
      'CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Authorization: Basic d3Jvbmc6d3Jvbmc=\r\n\r\n'
    )
    expect(connectBadAuth.statusCode).toBe(407)
    expect(connectBadAuth.headers['proxy-authenticate']).toBe('Basic realm="openpi"')
  })

  it('blocks disallowed hosts, explicit deny rules, non-80/443 ports, and SSRF DNS responses with 403 + header + callback', async () => {
    const blocked: Array<{ host: string; port: number; reason: string }> = []
    const rules: PermissionRule[] = [
      {
        id: 'deny-npm',
        scope: 'local',
        category: 'network_host',
        action: 'deny',
        pattern: 'registry.npmjs.org',
        createdAt: '2026-12-18T00:00:00Z',
      },
      {
        id: 'allow-rebind',
        scope: 'local',
        category: 'network_host',
        action: 'allow',
        pattern: 'ssrf.example.com',
        createdAt: '2026-12-18T00:00:00Z',
      },
    ]
    const lookupSpy = vi.fn(async (host: string) =>
      resolveAndValidatePublicHost(host, async () => [{ address: '169.254.169.254', family: 4 }])
    )
    const { port, token } = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => rules,
      upstreamEnv: {},
      resolvePublicHost: lookupSpy,
      onBlocked: (ev) => blocked.push(ev),
    })

    const auth = authHeader(token)

    const unknown = await sendRawProxyRequest(
      port,
      `GET http://evil.example.com/steal HTTP/1.1\r\nHost: evil.example.com\r\nProxy-Authorization: ${auth}\r\nConnection: close\r\n\r\n`
    )
    expect(unknown.statusCode).toBe(403)
    expect(unknown.headers['x-openpi-blocked-host']).toBe('evil.example.com')

    const deniedCurated = await sendRawProxyRequest(
      port,
      `CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Authorization: ${auth}\r\n\r\n`
    )
    expect(deniedCurated.statusCode).toBe(403)
    expect(deniedCurated.headers['x-openpi-blocked-host']).toBe('registry.npmjs.org')

    const badPort = await sendRawProxyRequest(
      port,
      `CONNECT github.com:22 HTTP/1.1\r\nHost: github.com:22\r\nProxy-Authorization: ${auth}\r\n\r\n`
    )
    expect(badPort.statusCode).toBe(403)

    const ssrf = await sendRawProxyRequest(
      port,
      `CONNECT ssrf.example.com:443 HTTP/1.1\r\nHost: ssrf.example.com:443\r\nProxy-Authorization: ${auth}\r\n\r\n`
    )
    expect(ssrf.statusCode).toBe(403)
    expect(ssrf.headers['x-openpi-blocked-host']).toBe('ssrf.example.com')
    expect(lookupSpy).toHaveBeenCalledTimes(1)
    expect(
      blocked.some((b) => b.host === 'ssrf.example.com' && b.reason.includes('169.254.169.254'))
    ).toBe(true)
  })

  it('chains plain HTTP and CONNECT through an upstream corporate HTTP proxy, stripping hop-by-hop headers and enforcing allowlist first', async () => {
    const receivedHttpHeaders: Array<http.IncomingHttpHeaders> = []
    const receivedConnects: Array<{ url: string; auth?: string }> = []

    const echoServer = net.createServer((socket) => {
      socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('ECHO:'), chunk])))
    })
    await new Promise<void>((resolve) => echoServer.listen(0, '127.0.0.1', resolve))
    const echoPort = (echoServer.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(echoServer))

    const { server: corpProxy, port: corpPort } = await listenHttp(cleanups, (req, res) => {
      receivedHttpHeaders.push({ ...req.headers })
      const payload = `CORP_HTTP:${req.url}`
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Length': String(Buffer.byteLength(payload)),
        Connection: 'close',
      })
      res.end(payload)
    })
    corpProxy.on('connect', (req, clientSocket, head) => {
      receivedConnects.push({
        url: req.url ?? '',
        auth:
          typeof req.headers['proxy-authorization'] === 'string'
            ? req.headers['proxy-authorization']
            : undefined,
      })
      const target = net.connect({ host: '127.0.0.1', port: echoPort }, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) target.write(head)
        clientSocket.pipe(target)
        target.pipe(clientSocket)
      })
      target.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => target.destroy())
    })

    const { port, token, handle } = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {
        HTTP_PROXY: `http://corpuser:corppass@127.0.0.1:${corpPort}`,
        HTTPS_PROXY: `http://corpuser:corppass@127.0.0.1:${corpPort}`,
      },
    })
    const auth = authHeader(token)

    const httpRes = await sendRawProxyRequest(
      port,
      [
        'GET http://registry.npmjs.org/openpi HTTP/1.1',
        'Host: registry.npmjs.org',
        `Proxy-Authorization: ${auth}`,
        'Proxy-Connection: keep-alive',
        'Connection: close, x-secret-hop',
        'X-Secret-Hop: should-be-stripped',
        'X-Keep-Me: yes',
        '',
        '',
      ].join('\r\n')
    )
    expect(httpRes.statusCode).toBe(200)
    expect(httpRes.body).toBe('CORP_HTTP:http://registry.npmjs.org/openpi')
    expect(receivedHttpHeaders).toHaveLength(1)
    expect(receivedHttpHeaders[0]['proxy-authorization']).toBe(
      `Basic ${Buffer.from('corpuser:corppass').toString('base64')}`
    )
    expect(receivedHttpHeaders[0]['proxy-connection']).toBeUndefined()
    expect(receivedHttpHeaders[0]['x-secret-hop']).toBeUndefined()
    expect(receivedHttpHeaders[0]['x-keep-me']).toBe('yes')

    const blockedRes = await sendRawProxyRequest(
      port,
      `GET http://blocked.example.com/nope HTTP/1.1\r\nHost: blocked.example.com\r\nProxy-Authorization: ${auth}\r\nConnection: close\r\n\r\n`
    )
    expect(blockedRes.statusCode).toBe(403)
    expect(receivedHttpHeaders).toHaveLength(1)

    const tunnelReply = await new Promise<string>((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port }, () => {
        sock.write(
          `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${auth}\r\n\r\nHEAD_BYTES`
        )
      })
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (buf.includes('ECHO:HEAD_BYTES')) sock.write('PING')
        if (buf.includes('ECHO:PING')) {
          sock.end()
          resolve(buf)
        }
      })
      sock.on('error', reject)
    })
    expect(tunnelReply).toContain('HTTP/1.1 200 Connection Established')
    expect(tunnelReply).toContain('ECHO:HEAD_BYTES')
    expect(tunnelReply).toContain('ECHO:PING')
    expect(receivedConnects).toEqual([
      {
        url: 'github.com:443',
        auth: `Basic ${Buffer.from('corpuser:corppass').toString('base64')}`,
      },
    ])

    const heldSock = net.connect({ host: '127.0.0.1', port }, () => {
      heldSock.write(
        `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${auth}\r\n\r\n`
      )
    })
    await new Promise<void>((resolve) => heldSock.once('data', () => resolve()))
    const t0 = Date.now()
    await handle.stop()
    expect(Date.now() - t0).toBeLessThan(1000)
    heldSock.destroy()
  })

  it('fails closed on unsupported socks5 proxy and blocks plain HTTP SSRF DNS responses', async () => {
    const warnings: string[] = []
    const socks = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: { HTTPS_PROXY: 'socks5://user:pass@127.0.0.1:1080' },
      onWarn: (msg) => warnings.push(msg),
    })
    const socksRes = await sendRawProxyRequest(
      socks.port,
      `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(socks.token)}\r\n\r\n`
    )
    expect(socksRes.statusCode).toBe(502)
    expect(warnings.some((w) => w.includes('socks5:'))).toBe(true)

    const ssrfProxy = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
      resolvePublicHost: async (host) => {
        throw new EgressSsrfError(host, '127.0.0.1', 'resolved to non-public IP 127.0.0.1')
      },
    })
    const ssrfRes = await sendRawProxyRequest(
      ssrfProxy.port,
      `GET http://registry.npmjs.org/x HTTP/1.1\r\nHost: registry.npmjs.org\r\nProxy-Authorization: ${authHeader(ssrfProxy.token)}\r\nConnection: close\r\n\r\n`
    )
    expect(ssrfRes.statusCode).toBe(403)
    expect(ssrfRes.headers['x-openpi-blocked-host']).toBe('registry.npmjs.org')
  })
})
