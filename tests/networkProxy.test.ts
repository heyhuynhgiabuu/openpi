import { describe, expect, it, vi } from 'vitest'
import {
  buildApiNetUserAgent,
  createElectronNetworkFetch,
  normalizeNetworkFetchError,
} from '../electron/services/networkProxy'

describe('buildApiNetUserAgent', () => {
  it('returns an honest non-browser OpenPi User-Agent', () => {
    expect(buildApiNetUserAgent('0.10.0')).toBe('OpenPi/0.10.0')
    expect(buildApiNetUserAgent('  ')).toBe('OpenPi')
    expect(buildApiNetUserAgent('0.10.0')).not.toMatch(/Electron\/|Chrome\//)
  })
})

describe('normalizeNetworkFetchError', () => {
  it('converts Electron net::ERR_* Error into TypeError preserving cause', () => {
    const raw = new Error('net::ERR_PROXY_CONNECTION_FAILED')
    const normalized = normalizeNetworkFetchError(raw)
    expect(normalized).toBeInstanceOf(TypeError)
    expect((normalized as TypeError).message).toContain('net::ERR_PROXY_CONNECTION_FAILED')
    expect((normalized as TypeError).cause).toBe(raw)
  })

  it('preserves AbortError, TimeoutError, and existing TypeError untouched', () => {
    const abortErr = new DOMException('Aborted', 'AbortError')
    const timeoutErr = new DOMException('Timed out', 'TimeoutError')
    const typeErr = new TypeError('already type error')
    expect(normalizeNetworkFetchError(abortErr)).toBe(abortErr)
    expect(normalizeNetworkFetchError(timeoutErr)).toBe(timeoutErr)
    expect(normalizeNetworkFetchError(typeErr)).toBe(typeErr)
  })
})

describe('createElectronNetworkFetch', () => {
  it('routes http/https string, URL, and Request inputs to sessionFetch with credentials: omit', async () => {
    const sessionFetch = vi.fn(async () => new Response('ok', { status: 200 }))
    const fallbackFetch = vi.fn(async () => new Response('fallback', { status: 200 }))
    const wrapped = createElectronNetworkFetch({ sessionFetch, fallbackFetch })

    await wrapped('https://api.example.test/v1', { method: 'POST' })
    expect(sessionFetch).toHaveBeenLastCalledWith('https://api.example.test/v1', {
      method: 'POST',
      credentials: 'omit',
    })

    const url = new URL('http://127.0.0.1:11434/api/tags')
    await wrapped(url)
    expect(sessionFetch).toHaveBeenLastCalledWith('http://127.0.0.1:11434/api/tags', {
      credentials: 'omit',
    })

    const req = new Request('https://api.example.test/v2', { method: 'POST', body: '{}' })
    await wrapped(req)
    expect(sessionFetch).toHaveBeenLastCalledWith(req, { credentials: 'omit' })
    expect(fallbackFetch).not.toHaveBeenCalled()
  })

  it('delegates non-HTTP(S) schemes and redirect: manual (init or Request) to fallbackFetch', async () => {
    const sessionFetch = vi.fn(async () => new Response('session', { status: 200 }))
    const fallbackFetch = vi.fn(async () => new Response('fallback', { status: 200 }))
    const wrapped = createElectronNetworkFetch({ sessionFetch, fallbackFetch })

    await wrapped('data:text/plain;base64,aGVsbG8=')
    await wrapped('file:///tmp/test.txt')
    await wrapped('https://api.example.test/redir', { redirect: 'manual' })
    await wrapped(new Request('https://api.example.test/redir2', { redirect: 'manual' }))

    expect(fallbackFetch).toHaveBeenCalledTimes(4)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('normalizes net::ERR_* thrown by sessionFetch into TypeError', async () => {
    const sessionFetch = vi.fn(async () => {
      throw new Error('net::ERR_CONNECTION_REFUSED')
    })
    const fallbackFetch = vi.fn()
    const wrapped = createElectronNetworkFetch({ sessionFetch, fallbackFetch })

    await expect(wrapped('https://api.example.test/v1')).rejects.toThrow(TypeError)
  })
})
