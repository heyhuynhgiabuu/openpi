import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { EgressSsrfError } from '../electron/services/egressIpGuard'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { resolveAndValidateSearxngHost, runWebSearch } from '../electron/services/webSearch'
import {
  isAllowedSearxngIp,
  validateSearxngUrl,
  WebSearchStore,
} from '../electron/services/webSearchStore'

function makeFakeCipher(available = true) {
  let isAvail = available
  const encrypt = vi.fn(async (text: string) => {
    if (!isAvail) throw new Error('safeStorage unavailable')
    return Buffer.from(Buffer.from(text, 'utf8').toString('base64'), 'utf8')
  })
  const decrypt = vi.fn(async (buf: Buffer) => {
    if (!isAvail) throw new Error('safeStorage unavailable')
    return Buffer.from(buf.toString('utf8'), 'base64').toString('utf8')
  })
  const cipher: CredentialCipher = { isAvailable: async () => isAvail, encrypt, decrypt }
  return { cipher, encrypt, decrypt, setAvailable: (v: boolean) => (isAvail = v) }
}

describe('webSearch & WebSearchStore', () => {
  let tmpDir: string
  let unifiedDb: UnifiedDatabase

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-search-'))
    unifiedDb = await openUnifiedDatabase(path.join(tmpDir, 'openpi.sqlite'))
  })

  afterEach(async () => {
    await unifiedDb.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('validates SearXNG IPs: allows public/loopback/LAN, blocks IMDS/0.0.0.0/link-local/zone', () => {
    expect(isAllowedSearxngIp('93.184.216.34')).toBe(true)
    expect(isAllowedSearxngIp('127.0.0.1')).toBe(true)
    expect(isAllowedSearxngIp('::1')).toBe(true)
    expect(isAllowedSearxngIp('10.0.0.5')).toBe(true)
    expect(isAllowedSearxngIp('172.16.0.1')).toBe(true)
    expect(isAllowedSearxngIp('192.168.1.20')).toBe(true)
    expect(isAllowedSearxngIp('fc00::1')).toBe(true)
    expect(isAllowedSearxngIp('::ffff:127.0.0.1')).toBe(true)

    expect(isAllowedSearxngIp('0.0.0.0')).toBe(false)
    expect(isAllowedSearxngIp('169.254.169.254')).toBe(false)
    expect(isAllowedSearxngIp('::ffff:169.254.169.254')).toBe(false)
    expect(isAllowedSearxngIp('fe80::1')).toBe(false)
    expect(isAllowedSearxngIp('224.0.0.1')).toBe(false)
    expect(isAllowedSearxngIp('ff02::1')).toBe(false)
    expect(isAllowedSearxngIp('fe80::1%en0')).toBe(false)

    expect(validateSearxngUrl('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080')
    expect(validateSearxngUrl('http://localhost:8080/my%20search')).toBe(
      'http://localhost:8080/my%20search'
    )
    expect(() => validateSearxngUrl('http://localhost:0')).toThrow(/port/i)
    expect(() => validateSearxngUrl('http://169.254.169.254/')).toThrow(/not allowed/i)
    expect(() => validateSearxngUrl('http://0251.0376.0251.0376/')).toThrow(/not allowed/i)
    expect(() => validateSearxngUrl('http://user:pass@127.0.0.1:8080')).toThrow(/credentials/i)
    expect(() => validateSearxngUrl('ftp://127.0.0.1:8080')).toThrow(/http/i)
  })

  it('validates SearXNG host resolution directly via resolveAndValidateSearxngHost', async () => {
    expect(await resolveAndValidateSearxngHost('127.0.0.1')).toEqual([
      { address: '127.0.0.1', family: 4 },
    ])
    expect(await resolveAndValidateSearxngHost('::1')).toEqual([{ address: '::1', family: 6 }])
    expect(await resolveAndValidateSearxngHost('192.168.1.5')).toEqual([
      { address: '192.168.1.5', family: 4 },
    ])
    expect(await resolveAndValidateSearxngHost('93.184.216.34')).toEqual([
      { address: '93.184.216.34', family: 4 },
    ])

    await expect(
      resolveAndValidateSearxngHost('searx.local', async () => [
        { address: '169.254.169.254', family: 4 },
      ])
    ).rejects.toBeInstanceOf(EgressSsrfError)
    await expect(
      resolveAndValidateSearxngHost('searx.local', async () => [{ address: '0.0.0.0', family: 4 }])
    ).rejects.toBeInstanceOf(EgressSsrfError)
    await expect(
      resolveAndValidateSearxngHost('searx.local', async () => [{ address: 'fe80::1', family: 6 }])
    ).rejects.toBeInstanceOf(EgressSsrfError)
    await expect(resolveAndValidateSearxngHost('empty.local', async () => [])).rejects.toThrow(
      /no addresses/i
    )
  })

  it('encrypts API keys in SQLite, avoids decrypting in getStatus, and fails closed when unavailable', async () => {
    const prefs = new Map<string, string>()
    const fake = makeFakeCipher(true)
    const store = await WebSearchStore.open(unifiedDb.db, fake.cipher, {
      getPref: (k) => prefs.get(k) ?? null,
      setPref: (k, v) => {
        if (v === null) prefs.delete(k)
        else prefs.set(k, v)
      },
    })

    await expect(store.saveConfig({ provider: 'brave', apiKey: 'bad\r\nkey' })).rejects.toThrow(
      /control characters|newlines/i
    )
    await expect(store.saveConfig({ provider: 'brave', apiKey: 'bad\0key' })).rejects.toThrow(
      /control characters|newlines/i
    )
    await expect(store.saveConfig({ provider: 'brave', apiKey: 'sk-test\u200b' })).rejects.toThrow(
      /printable ASCII/i
    )

    const saved = await store.saveConfig({ provider: 'brave', apiKey: 'brave-secret-123' })
    expect(saved.configured).toBe(true)
    expect(saved.hasApiKey).toBe(true)
    expect(store.getActiveProviderHost()).toBe('api.search.brave.com')

    fake.decrypt.mockClear()
    const status = await store.getStatus()
    expect(status.configured).toBe(true)
    expect(fake.decrypt).not.toHaveBeenCalled()

    const resolved = await store.resolveActiveConfig()
    expect(resolved?.apiKey).toBe('brave-secret-123')

    fake.setAvailable(false)
    const degraded = await store.getStatus()
    expect(degraded.configured).toBe(false)
    expect(degraded.error).toMatch(/unavailable/i)
    await expect(store.resolveActiveConfig()).rejects.toThrow(/unavailable/i)

    fake.setAvailable(true)
    const cleared = await store.clear()
    expect(cleared.provider).toBe('none')
    expect(cleared.hasApiKey).toBe(false)
    expect(await store.resolveActiveConfig()).toBeNull()
  })

  it('formats Brave, Tavily, Exa, and SearXNG requests, disables redirects, and scrubs keys from errors', async () => {
    const seen: Array<{
      method: string
      url: string
      headers: Record<string, string>
      body?: string
    }> = []
    const run = async (
      provider: 'brave' | 'tavily' | 'exa' | 'searxng',
      payload: unknown,
      apiKey: string | null = 'super-secret-token'
    ) =>
      runWebSearch(
        {
          provider,
          host: provider === 'searxng' ? '127.0.0.1' : `api.${provider}.test`,
          apiKey,
          searxngUrl: provider === 'searxng' ? 'http://127.0.0.1:8080' : null,
        },
        'solidjs 2',
        {
          maxResults: 2,
          requestOnce: async (req) => {
            seen.push({
              method: req.method,
              url: req.url.href,
              headers: req.headers,
              body: req.body,
            })
            return {
              status: 200,
              headers: { 'content-type': 'application/json' },
              body: Buffer.from(JSON.stringify(payload)),
              wireBytes: 100,
            }
          },
        }
      )

    const braveOut = await run('brave', {
      web: { results: [{ title: 'Solid', url: 'https://solidjs.com', description: 'Fast UI' }] },
    })
    expect(braveOut).toContain('1. Solid')
    expect(seen[0].headers['X-Subscription-Token']).toBe('super-secret-token')

    await run('tavily', {
      results: [{ title: 'T', url: 'https://t.test', content: 'Tavily snippet' }],
    })
    expect(seen[1].method).toBe('POST')
    expect(seen[1].body).toContain('"api_key":"super-secret-token"')

    await run('exa', {
      results: [{ title: 'E', url: 'https://e.test', text: 'Exa snippet' }],
    })
    expect(seen[2].headers['x-api-key']).toBe('super-secret-token')

    await run(
      'searxng',
      { results: [{ title: 'S', url: 'https://s.test', content: 'Local' }] },
      null
    )
    expect(seen[3].url).toBe('http://127.0.0.1:8080/search?format=json&q=solidjs+2')
    expect(seen[3].headers.Authorization).toBeUndefined()

    await expect(
      runWebSearch(
        { provider: 'brave', host: 'api.search.brave.com', apiKey: 'secret-xyz', searxngUrl: null },
        'test',
        {
          requestOnce: async () => ({
            status: 302,
            headers: { location: 'https://evil.example/' },
            body: Buffer.alloc(0),
            wireBytes: 0,
          }),
        }
      )
    ).rejects.toThrow(/unexpected redirect/i)

    await expect(
      runWebSearch(
        { provider: 'brave', host: 'api.search.brave.com', apiKey: 'secret-xyz', searxngUrl: null },
        'test',
        {
          requestOnce: async () => {
            throw new Error('upstream leaked secret-xyz')
          },
        }
      )
    ).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      return !msg.includes('secret-xyz') && msg.includes('[redacted]')
    })
  })

  it('refuses real HTTP 302 redirects end-to-end through pinnedHttpRequest without following', async () => {
    let stolenHits = 0
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/stolen')) {
        stolenHits += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ results: [] }))
        return
      }
      const addr = server.address()
      const port = addr && typeof addr !== 'string' ? addr.port : 0
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/stolen` })
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address')
      await expect(
        runWebSearch(
          {
            provider: 'searxng',
            host: '127.0.0.1',
            apiKey: 'local-key',
            searxngUrl: `http://127.0.0.1:${addr.port}`,
          },
          'query',
          { env: {} }
        )
      ).rejects.toThrow(/unexpected redirect/i)
      expect(stolenHits).toBe(0)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
