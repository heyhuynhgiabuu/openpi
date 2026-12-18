import http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEgressProxy, type EgressProxyHandle } from '../electron/services/egressProxy'
import { EgressSsrfError, resolveAndValidatePublicHost } from '../electron/services/egressIpGuard'
import type { PermissionRule } from '../src/lib/permissionTypes'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn) await fn().catch(() => undefined)
  }
})

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => {
    if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
      ;(server as http.Server).closeAllConnections()
    }
    server.close(() => resolve())
  })
}

async function listenHttp(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as net.AddressInfo
  cleanups.push(() => closeServer(server))
  return { server, port: addr.port }
}

function sendRawProxyRequest(
  port: number,
  rawRequest: string
): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      sock.write(rawRequest)
    })
    let data = ''
    sock.on('data', (chunk) => {
      data += chunk.toString('utf8')
    })
    sock.on('error', reject)
    sock.on('end', () => {
      const [head = '', ...rest] = data.split('\r\n\r\n')
      const lines = head.split('\r\n')
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(lines[0] ?? '')
      const headers: Record<string, string> = {}
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(':')
        if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim()
      }
      resolve({
        statusCode: statusMatch ? Number(statusMatch[1]) : 0,
        headers,
        body: rest.join('\r\n\r\n'),
      })
    })
  })
}

function authHeader(token: string): string {
  return `Basic ${Buffer.from(`openpi:${token}`).toString('base64')}`
}

async function startProxy(
  opts: Parameters<typeof createEgressProxy>[0]
): Promise<{ handle: EgressProxyHandle; port: number; token: string }> {
  const handle = createEgressProxy(opts)
  cleanups.push(() => handle.stop())
  const ep = await handle.ensureEndpoint()
  return { handle, ...ep }
}

describe('egressProxy loopback HTTP & CONNECT enforcement', () => {
  it('returns 407 Proxy Authentication Required when credentials are missing or invalid', async () => {
    const { port } = await startProxy({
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
    const { port, token } = await startProxy({
      isEnabled: () => true,
      getRules: () => rules,
      upstreamEnv: {},
      resolvePublicHost: lookupSpy,
      onBlocked: (ev) => blocked.push(ev),
    })

    const auth = authHeader(token)

    // Unknown host -> 403
    const unknown = await sendRawProxyRequest(
      port,
      `GET http://evil.example.com/steal HTTP/1.1\r\nHost: evil.example.com\r\nProxy-Authorization: ${auth}\r\nConnection: close\r\n\r\n`
    )
    expect(unknown.statusCode).toBe(403)
    expect(unknown.headers['x-openpi-blocked-host']).toBe('evil.example.com')

    // Explicit deny overrides curated allowlist
    const deniedCurated = await sendRawProxyRequest(
      port,
      `CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\nProxy-Authorization: ${auth}\r\n\r\n`
    )
    expect(deniedCurated.statusCode).toBe(403)
    expect(deniedCurated.headers['x-openpi-blocked-host']).toBe('registry.npmjs.org')

    // Non-80/443 port blocked
    const badPort = await sendRawProxyRequest(
      port,
      `CONNECT github.com:22 HTTP/1.1\r\nHost: github.com:22\r\nProxy-Authorization: ${auth}\r\n\r\n`
    )
    expect(badPort.statusCode).toBe(403)

    // Allowlisted host whose DNS resolves to IMDS 169.254.169.254 -> 403 SSRF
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

    const { server: corpProxy, port: corpPort } = await listenHttp((req, res) => {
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

    const { port, token, handle } = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {
        HTTP_PROXY: `http://corpuser:corppass@127.0.0.1:${corpPort}`,
        HTTPS_PROXY: `http://corpuser:corppass@127.0.0.1:${corpPort}`,
      },
    })
    const auth = authHeader(token)

    // 1. Plain HTTP to curated host forwards to corporate proxy, replaces Proxy-Authorization, strips custom Connection header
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

    // 2. Disallowed host is blocked BEFORE reaching corporate proxy
    const blockedRes = await sendRawProxyRequest(
      port,
      `GET http://blocked.example.com/nope HTTP/1.1\r\nHost: blocked.example.com\r\nProxy-Authorization: ${auth}\r\nConnection: close\r\n\r\n`
    )
    expect(blockedRes.statusCode).toBe(403)
    expect(receivedHttpHeaders).toHaveLength(1)

    // 3. CONNECT tunnel forwards head + bidirectional payloads and tears down cleanly on stop()
    const tunnelReply = await new Promise<string>((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port }, () => {
        sock.write(
          `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${auth}\r\n\r\nHEAD_BYTES`
        )
      })
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (buf.includes('ECHO:HEAD_BYTES')) {
          sock.write('PING')
        }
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

    // 4. stop() finishes promptly even while a CONNECT tunnel is still open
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

  it('fails closed with 502 and warning on unsupported socks5 upstream proxy', async () => {
    const warnings: string[] = []
    const { port, token } = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: { HTTPS_PROXY: 'socks5://user:pass@127.0.0.1:1080' },
      onWarn: (msg) => warnings.push(msg),
    })
    const res = await sendRawProxyRequest(
      port,
      `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(token)}\r\n\r\n`
    )
    expect(res.statusCode).toBe(502)
    expect(warnings.some((w) => w.includes('socks5:'))).toBe(true)
  })

  it('blocks plain HTTP when DNS resolves to non-public IP via EgressSsrfError', async () => {
    const { port, token } = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
      resolvePublicHost: async (host) => {
        throw new EgressSsrfError(host, '127.0.0.1', 'resolved to non-public IP 127.0.0.1')
      },
    })
    const res = await sendRawProxyRequest(
      port,
      `GET http://registry.npmjs.org/x HTTP/1.1\r\nHost: registry.npmjs.org\r\nProxy-Authorization: ${authHeader(token)}\r\nConnection: close\r\n\r\n`
    )
    expect(res.statusCode).toBe(403)
    expect(res.headers['x-openpi-blocked-host']).toBe('registry.npmjs.org')
  })

  it('handles direct CONNECT success & 502 flush, client TCP RST, chained EOF, and start/stop races', async () => {
    // 1. Direct CONNECT success with pinned lookup + autoSelectFamily: true
    const directEcho = net.createServer((socket) => {
      socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('DIRECT:'), chunk])))
    })
    await new Promise<void>((resolve) => directEcho.listen(0, '127.0.0.1', resolve))
    const directEchoPort = (directEcho.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(directEcho))

    const seenConnectOpts: net.NetConnectOpts[] = []
    const directOk = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
      resolvePublicHost: async () => [{ address: '93.184.216.34', family: 4 }],
      connectTcp: (opts) => {
        seenConnectOpts.push(opts)
        return net.connect({ host: '127.0.0.1', port: directEchoPort })
      },
    })
    const directReply = await new Promise<string>((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port: directOk.port }, () => {
        sock.write(
          `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(directOk.token)}\r\n\r\nHELLO`
        )
      })
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (buf.includes('DIRECT:HELLO')) {
          sock.end()
          resolve(buf)
        }
      })
      sock.on('error', reject)
    })
    expect(directReply).toContain('HTTP/1.1 200 Connection Established')
    expect(directReply).toContain('DIRECT:HELLO')
    expect(seenConnectOpts).toHaveLength(1)
    expect('autoSelectFamily' in seenConnectOpts[0] && seenConnectOpts[0].autoSelectFamily).toBe(
      true
    )

    // 2. Direct CONNECT upstream error (ECONNREFUSED) flushes intact 502 status & body
    const tmpSrv = net.createServer()
    await new Promise<void>((resolve) => tmpSrv.listen(0, '127.0.0.1', resolve))
    const closedPort = (tmpSrv.address() as net.AddressInfo).port
    await closeServer(tmpSrv)

    const directFail = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
      resolvePublicHost: async () => [{ address: '93.184.216.34', family: 4 }],
      connectTcp: () => net.connect({ host: '127.0.0.1', port: closedPort }),
    })
    const failRes = await sendRawProxyRequest(
      directFail.port,
      `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(directFail.token)}\r\n\r\n`
    )
    expect(failRes.statusCode).toBe(502)
    expect(failRes.body).toContain('github.com')

    // 3. Client TCP RST during pending CONNECT DNS must NOT trigger uncaughtException
    const dnsGate: { release: () => void } = { release: () => undefined }
    const dnsEnteredGate: { mark: () => void } = { mark: () => undefined }
    const dnsEnteredP = new Promise<void>((resolve) => {
      dnsEnteredGate.mark = resolve
    })
    const rstProxy = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
      resolvePublicHost: async () => {
        dnsEnteredGate.mark()
        await new Promise<void>((resolve) => {
          dnsGate.release = resolve
        })
        return [{ address: '93.184.216.34', family: 4 }]
      },
      connectTcp: () => net.connect({ host: '127.0.0.1', port: closedPort }),
    })
    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      const rstSock = net.connect({ host: '127.0.0.1', port: rstProxy.port }, () => {
        rstSock.write(
          `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(rstProxy.token)}\r\n\r\n`
        )
      })
      rstSock.on('error', () => undefined)
      await dnsEnteredP
      rstSock.resetAndDestroy()
      await new Promise<void>((resolve) => setTimeout(resolve, 25))
      dnsGate.release()
      await new Promise<void>((resolve) => setTimeout(resolve, 25))
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
    }

    // 4. Chained upstream proxy that closes cleanly (EOF) before completing CONNECT -> 502 (no hang)
    const eofProxy = net.createServer((sock) => {
      sock.once('data', () => sock.end())
    })
    await new Promise<void>((resolve) => eofProxy.listen(0, '127.0.0.1', resolve))
    const eofPort = (eofProxy.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(eofProxy))

    const chained = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: { HTTPS_PROXY: `http://127.0.0.1:${eofPort}` },
    })
    const eofRes = await sendRawProxyRequest(
      chained.port,
      `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(chained.token)}\r\n\r\n`
    )
    expect(eofRes.statusCode).toBe(502)

    // 5. Concurrent ensureEndpoint() vs stop() rejects instead of returning a stopped port
    const raceHandle = createEgressProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: {},
    })
    cleanups.push(() => raceHandle.stop())
    const startP = raceHandle.ensureEndpoint()
    const stopP = raceHandle.stop()
    await expect(startP).rejects.toThrow(/stopped/i)
    await stopP

    // 6. Truncated mid-body upstream HTTP response (clean TCP FIN) closes downstream socket promptly
    const truncSrv = net.createServer((sock) => {
      sock.once('data', () => {
        sock.end('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\npartial')
      })
    })
    await new Promise<void>((resolve) => truncSrv.listen(0, '127.0.0.1', resolve))
    const truncPort = (truncSrv.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(truncSrv))

    const truncProxy = await startProxy({
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: { HTTP_PROXY: `http://127.0.0.1:${truncPort}` },
    })
    const t0 = Date.now()
    const truncRes = await new Promise<{ closed: boolean; raw: string }>((resolve) => {
      let raw = ''
      const sock = net.connect({ host: '127.0.0.1', port: truncProxy.port }, () => {
        sock.write(
          `GET http://registry.npmjs.org/trunc HTTP/1.1\r\nHost: registry.npmjs.org\r\nProxy-Authorization: ${authHeader(truncProxy.token)}\r\nConnection: close\r\n\r\n`
        )
      })
      sock.on('data', (chunk) => {
        raw += chunk.toString('utf8')
      })
      sock.on('error', () => undefined)
      sock.on('close', () => resolve({ closed: true, raw }))
    })
    expect(truncRes.closed).toBe(true)
    expect(truncRes.raw).toContain('partial')
    expect(Date.now() - t0).toBeLessThan(2000)
  })
})
