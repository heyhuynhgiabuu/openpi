import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  MAX_UNIX_SOCKET_PATH_BYTES,
  normalizeAllowedOrigins,
  resolveDaemonBind,
} from '../daemon/bind'
import { buildExpectedHostHeaders, checkRequestOrigin } from '../daemon/httpOrigin'

function fakeReq(headers: IncomingMessage['headers']): IncomingMessage {
  return { headers } as IncomingMessage
}

describe('daemon/bind', () => {
  it('defaults to 127.0.0.1:8787 and refuses non-loopback hosts without opt-in', () => {
    expect(resolveDaemonBind()).toEqual({
      kind: 'tcp',
      host: DEFAULT_DAEMON_HOST,
      port: DEFAULT_DAEMON_PORT,
      allowNonLoopback: false,
    })
    expect(resolveDaemonBind({ host: 'LOCALHOST', port: 0 })).toEqual({
      kind: 'tcp',
      host: '127.0.0.1',
      port: 0,
      allowNonLoopback: false,
    })
    expect(() => resolveDaemonBind({ host: '0.0.0.0' })).toThrow(/non-loopback/)
    expect(() => resolveDaemonBind({ host: '100.64.0.1' })).toThrow(/non-loopback/)
    expect(resolveDaemonBind({ host: '0.0.0.0', allowNonLoopback: true })).toEqual({
      kind: 'tcp',
      host: '0.0.0.0',
      port: 8787,
      allowNonLoopback: true,
    })
    expect(() => resolveDaemonBind({ port: 70000 })).toThrow(/port/)
  })

  it('validates Unix socket path length on POSIX and rejects mixing socket + host', () => {
    expect(() => resolveDaemonBind({ socketPath: '/tmp/a.sock', host: '127.0.0.1' })).toThrow(
      /combine/
    )
    const longPath = `/tmp/${'a'.repeat(MAX_UNIX_SOCKET_PATH_BYTES)}.sock`
    expect(() => resolveDaemonBind({ socketPath: longPath, platform: 'darwin' })).toThrow(
      /103 bytes/
    )
    expect(resolveDaemonBind({ socketPath: '/tmp/openpi.sock', platform: 'darwin' })).toEqual({
      kind: 'unix',
      socketPath: '/tmp/openpi.sock',
    })
  })

  it('normalizes allowedOrigins and rejects wildcards, paths, and invalid schemes', () => {
    expect(
      normalizeAllowedOrigins([
        'https://pi.example.com/',
        'http://127.0.0.1:8787',
        'https://pi.example.com',
      ])
    ).toEqual(['https://pi.example.com', 'http://127.0.0.1:8787'])
    expect(() => normalizeAllowedOrigins(['*'])).toThrow(/Wildcard/)
    expect(() => normalizeAllowedOrigins(['https://pi.example.com/sub'])).toThrow(/bare origin/)
    expect(() => normalizeAllowedOrigins(['ftp://pi.example.com'])).toThrow(/protocol/)
    expect(() => normalizeAllowedOrigins(['not a url'])).toThrow(/Invalid/)
  })
})

describe('daemon/httpOrigin', () => {
  it('enforces explicit allowedOrigins and trustProxy without trusting X-Forwarded-Host', () => {
    const allowed = new Set(['https://openpi.ts.net'])
    expect(
      checkRequestOrigin(fakeReq({ origin: 'https://openpi.ts.net', host: '127.0.0.1:8787' }), {
        allowedOrigins: allowed,
      })
    ).toBeNull()

    // X-Forwarded-Proto ignored when trustProxy is false.
    expect(
      checkRequestOrigin(
        fakeReq({
          origin: 'https://proxy.example',
          host: 'proxy.example',
          'x-forwarded-proto': 'https',
        }),
        { trustProxy: false }
      )
    ).toBe('forbidden_origin')

    // Accepted when trustProxy is true and first proto token is https.
    expect(
      checkRequestOrigin(
        fakeReq({
          origin: 'https://proxy.example',
          host: 'proxy.example',
          'x-forwarded-proto': 'https, http',
        }),
        { trustProxy: true }
      )
    ).toBeNull()

    // X-Forwarded-Host is never trusted.
    expect(
      checkRequestOrigin(
        fakeReq({
          origin: 'https://evil.example',
          host: '127.0.0.1:8787',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'evil.example',
        }),
        { trustProxy: true }
      )
    ).toBe('forbidden_origin')

    // Missing Origin allowed on Unix socket only (or Sec-Fetch-Site: same-origin on TCP).
    expect(checkRequestOrigin(fakeReq({}), { isUnixSocket: true })).toBeNull()
    expect(checkRequestOrigin(fakeReq({}), { isUnixSocket: false })).toBe('forbidden_origin')
    expect(checkRequestOrigin(fakeReq({ 'sec-fetch-site': 'same-origin' }))).toBeNull()
  })

  it('rejects DNS-rebinding Host headers even when Origin echoes Host on direct TCP binds', () => {
    const expectedHosts = buildExpectedHostHeaders('127.0.0.1', 8787)
    expect(expectedHosts).not.toBeNull()
    expect(
      checkRequestOrigin(
        fakeReq({ host: 'attacker.example:8787', origin: 'http://attacker.example:8787' }),
        { expectedHosts }
      )
    ).toBe('forbidden_origin')
    expect(
      checkRequestOrigin(fakeReq({ host: 'localhost:8787', origin: 'http://localhost:8787' }), {
        expectedHosts,
      })
    ).toBeNull()
    expect(
      checkRequestOrigin(fakeReq({ host: '[::1]:8787', origin: 'http://[::1]:8787' }), {
        expectedHosts,
      })
    ).toBeNull()
    expect(buildExpectedHostHeaders('0.0.0.0', 8787)).toBeNull()
    expect(buildExpectedHostHeaders('::', 8787)).toBeNull()

    const lanHosts = buildExpectedHostHeaders('192.168.1.20', 8787, undefined, 'pi.local')
    expect(lanHosts?.has('192.168.1.20:8787')).toBe(true)
    expect(lanHosts?.has('pi.local:8787')).toBe(true)
    expect(lanHosts?.has('attacker.example:8787')).toBe(false)
    expect(
      checkRequestOrigin(fakeReq({ host: 'pi.local:8787', origin: 'http://pi.local:8787' }), {
        expectedHosts: lanHosts,
      })
    ).toBeNull()
  })
})
