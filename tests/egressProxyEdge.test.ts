import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createEgressProxy } from '../electron/services/egressProxy'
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

describe('egressProxy direct DNS pinning, CONNECT errors, truncation, and races', () => {
  it('uses pinned lookup via createConnection on direct plain HTTP without re-resolving DNS', async () => {
    const { port: targetPort } = await listenHttp(cleanups, (req, res) => {
      const body = `DIRECT_HTTP:${req.headers.host}:${req.url}`
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Length': String(Buffer.byteLength(body)),
        Connection: 'close',
      })
      res.end(body)
    })

    const dialedOpts: net.NetConnectOpts[] = []
    let lookupCalledWithAll = false
    const proxy = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => [
        {
          id: 'allow-nonexistent',
          scope: 'local',
          category: 'network_host',
          action: 'allow',
          pattern: 'rebind-test.invalid',
          createdAt: '2026-12-18T00:00:00Z',
        },
      ],
      upstreamEnv: {},
      resolvePublicHost: async () => [{ address: '93.184.216.34', family: 4 }],
      connectTcp: (opts) => {
        dialedOpts.push(opts)
        if ('lookup' in opts && typeof opts.lookup === 'function') {
          opts.lookup('rebind-test.invalid', { all: true }, (_err, addrs) => {
            if (Array.isArray(addrs) && addrs[0]?.address === '93.184.216.34') {
              lookupCalledWithAll = true
            }
          })
        }
        return net.connect({ host: '127.0.0.1', port: targetPort })
      },
    })

    // Hostname `rebind-test.invalid` fails real OS DNS — succeeds ONLY if createConnection ran!
    const res = await sendRawProxyRequest(
      proxy.port,
      `GET http://rebind-test.invalid/check?x=1 HTTP/1.1\r\nHost: rebind-test.invalid\r\nProxy-Authorization: ${authHeader(proxy.token)}\r\nConnection: close\r\n\r\n`
    )
    expect(res.statusCode).toBe(200)
    expect(res.body).toBe('DIRECT_HTTP:rebind-test.invalid:/check?x=1')
    expect(dialedOpts).toHaveLength(1)
    expect('autoSelectFamily' in dialedOpts[0] && dialedOpts[0].autoSelectFamily).toBe(true)
    expect(lookupCalledWithAll).toBe(true)
  })

  it('handles direct CONNECT success, intact 502 flush on ECONNREFUSED, and client TCP RST', async () => {
    const directEcho = net.createServer((socket) => {
      socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('DIRECT:'), chunk])))
    })
    await new Promise<void>((resolve) => directEcho.listen(0, '127.0.0.1', resolve))
    const directEchoPort = (directEcho.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(directEcho))

    const seenConnectOpts: net.NetConnectOpts[] = []
    const directOk = await startProxy(cleanups, {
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
    expect('autoSelectFamily' in seenConnectOpts[0] && seenConnectOpts[0].autoSelectFamily).toBe(
      true
    )

    const tmpSrv = net.createServer()
    await new Promise<void>((resolve) => tmpSrv.listen(0, '127.0.0.1', resolve))
    const closedPort = (tmpSrv.address() as net.AddressInfo).port
    await closeServer(tmpSrv)

    const directFail = await startProxy(cleanups, {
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

    const dnsGate: { release: () => void } = { release: () => undefined }
    const dnsEnteredGate: { mark: () => void } = { mark: () => undefined }
    const dnsEnteredP = new Promise<void>((resolve) => {
      dnsEnteredGate.mark = resolve
    })
    const rstProxy = await startProxy(cleanups, {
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
  })

  it('handles chained CONNECT EOF, truncated mid-body HTTP FIN, and ensureEndpoint/stop races', async () => {
    const eofProxy = net.createServer((sock) => {
      sock.once('data', () => sock.end())
    })
    await new Promise<void>((resolve) => eofProxy.listen(0, '127.0.0.1', resolve))
    const eofPort = (eofProxy.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(eofProxy))

    const chained = await startProxy(cleanups, {
      isEnabled: () => true,
      getRules: () => [],
      upstreamEnv: { HTTPS_PROXY: `http://127.0.0.1:${eofPort}` },
    })
    const eofRes = await sendRawProxyRequest(
      chained.port,
      `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\nProxy-Authorization: ${authHeader(chained.token)}\r\n\r\n`
    )
    expect(eofRes.statusCode).toBe(502)

    const truncSrv = net.createServer((sock) => {
      sock.once('data', () => {
        sock.end('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\npartial')
      })
    })
    await new Promise<void>((resolve) => truncSrv.listen(0, '127.0.0.1', resolve))
    const truncPort = (truncSrv.address() as net.AddressInfo).port
    cleanups.push(() => closeServer(truncSrv))

    const truncProxy = await startProxy(cleanups, {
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
  })
})
