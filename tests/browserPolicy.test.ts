import { describe, expect, it } from 'vitest'
import { isLoopbackHost, userNavigationAllowed } from '../electron/services/browser/browserPolicy'

describe('userNavigationAllowed', () => {
  it.each([
    'http://example.com',
    'https://example.com/path?q=1',
    'http://localhost:5173/app',
    'https://127.0.0.1:3000',
  ])('allows %s', (url) => {
    const verdict = userNavigationAllowed(url)
    expect(verdict).toEqual({ type: 'ok', url: new URL(url).href })
  })

  it.each([
    'file:///etc/hosts',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'chrome://settings',
    'devtools://devtools/bundled/inspector.html',
    'openpi-preview://abc/page.html',
    'ftp://example.com',
    'localfile:///?path=/etc/hosts',
  ])('blocks %s', (url) => {
    const verdict = userNavigationAllowed(url)
    expect(verdict.type).toBe('blocked')
  })

  it('blocks userinfo URLs that smuggle a trusted-looking host', () => {
    const verdict = userNavigationAllowed('http://localhost@evil.com/')
    expect(verdict.type).toBe('blocked')
  })

  it('blocks empty and whitespace input', () => {
    expect(userNavigationAllowed('').type).toBe('blocked')
    expect(userNavigationAllowed('   ').type).toBe('blocked')
  })

  it('prefixes scheme-less loopback with http', () => {
    expect(userNavigationAllowed('localhost:5173')).toEqual({
      type: 'ok',
      url: 'http://localhost:5173/',
    })
    expect(userNavigationAllowed('127.0.0.1:3000')).toEqual({
      type: 'ok',
      url: 'http://127.0.0.1:3000/',
    })
    expect(userNavigationAllowed('app.localhost:8080/x')).toEqual({
      type: 'ok',
      url: 'http://app.localhost:8080/x',
    })
  })

  it('prefixes scheme-less public hosts with https', () => {
    expect(userNavigationAllowed('example.com')).toEqual({
      type: 'ok',
      url: 'https://example.com/',
    })
  })
})

describe('isLoopbackHost', () => {
  it.each([
    '127.0.0.1',
    '127.0.0.2',
    '127.255.255.254',
    '::1',
    '[::1]',
    'localhost',
    'localhost.',
    'app.localhost',
  ])('recognises %s as loopback', (host) => {
    expect(isLoopbackHost(host)).toBe(true)
  })

  it.each([
    'localhost.evil.com',
    'evil.localhost.com',
    '0x7f000001',
    '2130706433',
    '0177.0.0.1',
    '128.0.0.1',
    'localhost2',
    'xn--localhst-6ed.com',
    '',
  ])('rejects %s (fail closed)', (host) => {
    expect(isLoopbackHost(host)).toBe(false)
  })
})
