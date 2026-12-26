import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  checkPreviewHttpOrigin,
  parsePreviewHostSlug,
  rewriteLoopbackLocation,
  sanitizeDownstreamHeaders,
  sanitizeSetCookieValue,
  sanitizeUpstreamHeaders,
  validateWsUpgradeRequest,
} from '../daemon/devPreviewHeaders'

describe('devPreviewHeaders sanitization and validation', () => {
  it('parses strictly valid p-<slug>.<baseDomain> hosts and rejects others', () => {
    expect(parsePreviewHostSlug('p-web-app.hbuu.tech', 'hbuu.tech')).toEqual({
      slug: 'web-app',
      normalizedHost: 'p-web-app.hbuu.tech',
    })
    expect(parsePreviewHostSlug('p-api.localhost:8790', 'localhost')?.slug).toBe('api')
    expect(parsePreviewHostSlug('coca.hbuu.tech', 'hbuu.tech')).toBeNull()
    expect(parsePreviewHostSlug('a.p-web.hbuu.tech', 'hbuu.tech')).toBeNull()
    expect(parsePreviewHostSlug('p-bad-.hbuu.tech', 'hbuu.tech')).toBeNull()
    expect(parsePreviewHostSlug('p--bad.hbuu.tech', 'hbuu.tech')).toBeNull()
  })

  it('strips Cookie, Authorization, Cf-Access-*, forwarded, and Connection-listed hop-by-hop headers upstream', () => {
    // SAFETY: exercise array-valued Connection header at runtime as Node can deliver duplicate headers.
    const raw = {
      host: 'p-web.hbuu.tech',
      origin: 'https://p-web.hbuu.tech',
      cookie: 'CF_Authorization=secret; coca_file_session=abc',
      authorization: 'Bearer secret',
      'cf-access-jwt-assertion': 'jwt',
      'cf-access-authenticated-user-email': 'me@example.com',
      'cf-connecting-ip': '1.2.3.4',
      'x-forwarded-for': '1.2.3.4',
      connection: ['keep-alive', 'x-custom-hop'],
      'x-custom-hop': 'should-drop',
      accept: 'text/html',
    } as unknown as IncomingHttpHeaders
    const out = sanitizeUpstreamHeaders(raw, '127.0.0.1:5173')
    expect(out.host).toBe('127.0.0.1:5173')
    expect(out.origin).toBe('http://127.0.0.1:5173')
    expect(out.accept).toBe('text/html')
    for (const forbidden of [
      'cookie',
      'authorization',
      'cf-access-jwt-assertion',
      'cf-access-authenticated-user-email',
      'cf-connecting-ip',
      'x-forwarded-for',
      'connection',
      'x-custom-hop',
    ]) {
      expect(out[forbidden]).toBeUndefined()
    }
  })

  it('removes all Domain attributes from Set-Cookie via RFC 6265 splitting without corrupting cookie values', () => {
    expect(
      sanitizeSetCookieValue(
        'sid=domain=keepme; Path=/; Domain=.hbuu.tech; HttpOnly; DOMAIN = .evil.com; domain'
      )
    ).toBe('sid=domain=keepme; Path=/; HttpOnly')
    expect(sanitizeSetCookieValue('plain=1')).toBe('plain=1')
  })

  it('drops HSTS/Alt-Svc and safely rewrites loopback Location headers without creating //evil.com', () => {
    expect(
      rewriteLoopbackLocation(
        'http://127.0.0.1:5173/login?next=/a',
        5173,
        'https://p-web.hbuu.tech'
      )
    ).toBe('https://p-web.hbuu.tech/login?next=/a')
    expect(rewriteLoopbackLocation('//localhost:5173/home', 5173, 'https://p-web.hbuu.tech')).toBe(
      'https://p-web.hbuu.tech/home'
    )
    expect(
      rewriteLoopbackLocation('http://127.0.0.1:5173//evil.com', 5173, 'https://p-web.hbuu.tech')
    ).toBe('https://p-web.hbuu.tech//evil.com')
    expect(
      rewriteLoopbackLocation('https://example.org/out', 5173, 'https://p-web.hbuu.tech')
    ).toBe('https://example.org/out')
    const downstream = sanitizeDownstreamHeaders(
      {
        'strict-transport-security': 'max-age=31536000; includeSubDomains',
        'alt-svc': 'h3=":443"',
        'set-cookie': ['a=1; Domain=.hbuu.tech; Path=/', 'b=2; Path=/'],
        location: 'http://[::1]:5173/dash',
      },
      5173,
      'https://p-web.hbuu.tech'
    )
    expect(downstream['strict-transport-security']).toBeUndefined()
    expect(downstream['alt-svc']).toBeUndefined()
    expect(downstream['set-cookie']).toEqual(['a=1; Path=/', 'b=2; Path=/'])
    expect(downstream.location).toBe('https://p-web.hbuu.tech/dash')
  })

  it('rejects malformed or cross-origin WebSocket upgrade requests', () => {
    const validKey = Buffer.alloc(16, 1).toString('base64')
    const base = {
      method: 'GET',
      url: '/hmr',
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': validKey,
        origin: 'https://p-web.hbuu.tech',
      },
    }
    const check = (
      override: Omit<Partial<typeof base>, 'headers'> & {
        headers?: Record<string, string | undefined>
      }
    ) => {
      const req = {
        ...base,
        ...override,
        headers: { ...base.headers, ...(override.headers ?? {}) },
      }
      // SAFETY: test stub supplies only fields read by validateWsUpgradeRequest.
      return validateWsUpgradeRequest(req as unknown as IncomingMessage, 'https://p-web.hbuu.tech')
    }

    expect(check({})).toEqual({ ok: true, target: '/hmr' })
    expect(check({ headers: { origin: undefined } }).ok).toBe(false)
    expect(check({ headers: { origin: 'https://coca.hbuu.tech' } }).ok).toBe(false)
    expect(check({ headers: { upgrade: 'h2c' } }).ok).toBe(false)
    expect(check({ headers: { 'transfer-encoding': 'chunked' } }).ok).toBe(false)
    expect(check({ headers: { 'content-length': '12' } }).ok).toBe(false)
    expect(check({ url: '//evil.com/ws' }).ok).toBe(false)
    expect(check({ url: '/ws\r\nX-Injected: 1' }).ok).toBe(false)
  })

  it('enforces Origin and Sec-Fetch-Site on preview HTTP requests while allowing top-level GET navigations', () => {
    const checkHttp = (method: string, headers: Record<string, string | undefined>) =>
      checkPreviewHttpOrigin(
        // SAFETY: stub supplies only method/headers accessed by checkPreviewHttpOrigin.
        { method, headers } as unknown as IncomingMessage,
        'https://p-web.hbuu.tech'
      )

    expect(
      checkHttp('GET', { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' })
    ).toEqual({ ok: true })
    expect(
      checkHttp('GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })
    ).toEqual({ ok: true })
    expect(
      checkHttp('POST', {
        origin: 'https://p-web.hbuu.tech',
        'sec-fetch-site': 'same-origin',
      })
    ).toEqual({ ok: true })
    expect(
      checkHttp('POST', { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' }).ok
    ).toBe(false)
    expect(checkHttp('POST', { origin: 'null' }).ok).toBe(false)
    expect(checkHttp('GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' }).ok).toBe(
      false
    )
  })
})
