import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { pinnedHttpRequest } from '../electron/services/webHttp'
import { openConnectSocket } from '../electron/services/webHttpProxy'

const servers: net.Server[] = []

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()))
  }
})

describe('webHttpProxy', () => {
  it('preserves coalesced post-CONNECT bytes and cleans up proxy timeout listener', async () => {
    const proxyServer = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\nCOALESCED_BYTES')
      })
    })
    servers.push(proxyServer)
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    const addr = proxyServer.address()
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address')

    const sock = await openConnectSocket(
      { hostname: '127.0.0.1', port: addr.port, proxyAuthorization: null },
      'example.com',
      443,
      2000
    )
    try {
      expect(sock.isPaused()).toBe(true)
      expect(sock.listenerCount('timeout')).toBe(0)
      const received = await new Promise<string>((resolve) => {
        sock.once('data', (chunk) => resolve(chunk.toString('utf8')))
        sock.resume()
      })
      expect(received).toBe('COALESCED_BYTES')
    } finally {
      sock.destroy()
    }
  })

  it('tears down preConnectedSocket cleanly on sync request throw, timeoutMs 0, and pre-aborted CONNECT', async () => {
    let connectHits = 0
    let proxyClosed = 0
    const proxyServer = net.createServer((socket) => {
      connectHits += 1
      socket.once('close', () => {
        proxyClosed += 1
      })
      socket.on('error', () => undefined)
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      })
    })
    servers.push(proxyServer)
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    const addr = proxyServer.address()
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address')
    const proxyUrl = `http://127.0.0.1:${addr.port}`

    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL('https://example.com/'),
        resolveHost: async () => [],
        timeoutMs: 0,
        env: { HTTPS_PROXY: proxyUrl },
      })
    ).rejects.toThrow(/timed out/i)
    expect(connectHits).toBe(0)

    const ac = new AbortController()
    ac.abort()
    await expect(
      openConnectSocket(
        { hostname: '127.0.0.1', port: addr.port, proxyAuthorization: null },
        'example.com',
        443,
        2000,
        ac.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(connectHits).toBe(0)

    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      await expect(
        pinnedHttpRequest({
          method: 'GET',
          url: new URL('https://example.com/'),
          headers: { 'X-Subscription-Token': 'sk-test\u200b' },
          resolveHost: async () => [],
          timeoutMs: 2000,
          env: { HTTPS_PROXY: proxyUrl },
        })
      ).rejects.toThrow(/Invalid character in header/i)
      await new Promise<void>((resolve) => {
        const check = () => (proxyClosed >= 1 ? resolve() : setTimeout(check, 10))
        check()
      })
      expect(connectHits).toBe(1)
      expect(proxyClosed).toBe(1)
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })
})
