import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { EgressSsrfError } from '../electron/services/egressIpGuard'
import { resolveAndValidateSearxngHost, runWebSearch } from '../electron/services/webSearch'

describe('webSearch', () => {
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
          port: provider === 'searxng' ? 8080 : 443,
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

    const braveEmpty = await run('brave', { type: 'search' })
    expect(braveEmpty).toContain('No results found.')

    await run('tavily', {
      results: [{ title: 'T', url: 'https://t.test', content: 'Tavily snippet' }],
    })
    expect(seen[2].method).toBe('POST')
    expect(seen[2].body).toContain('"api_key":"super-secret-token"')

    await run('exa', {
      results: [{ title: 'E', url: 'https://e.test', text: 'Exa snippet' }],
    })
    expect(seen[3].headers['x-api-key']).toBe('super-secret-token')

    await run(
      'searxng',
      { results: [{ title: 'S', url: 'https://s.test', content: 'Local' }] },
      null
    )
    expect(seen[4].url).toBe('http://127.0.0.1:8080/search?format=json&q=solidjs+2')
    expect(seen[4].headers.Authorization).toBeUndefined()

    await expect(
      runWebSearch(
        {
          provider: 'brave',
          host: 'api.search.brave.com',
          port: 443,
          apiKey: 'secret-xyz',
          searxngUrl: null,
        },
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
        {
          provider: 'brave',
          host: 'api.search.brave.com',
          port: 443,
          apiKey: 'secret-xyz',
          searxngUrl: null,
        },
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

  it('rejects malformed provider JSON payloads via Zod instead of reporting empty results', async () => {
    const runRaw = (provider: 'brave' | 'tavily' | 'exa' | 'searxng', payload: unknown) =>
      runWebSearch(
        {
          provider,
          host: provider === 'searxng' ? '127.0.0.1' : `api.${provider}.test`,
          port: provider === 'searxng' ? 8080 : 443,
          apiKey: 'key',
          searxngUrl: provider === 'searxng' ? 'http://127.0.0.1:8080' : null,
        },
        'query',
        {
          requestOnce: async () => ({
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: Buffer.from(JSON.stringify(payload)),
            wireBytes: 32,
          }),
        }
      )

    await expect(runRaw('brave', {})).rejects.toThrow(/unexpected response format/i)
    await expect(runRaw('brave', { type: 'ErrorResponse' })).rejects.toThrow(
      /unexpected response format/i
    )
    await expect(runRaw('brave', { type: 'ErrorResponse', web: { results: [] } })).rejects.toThrow(
      /unexpected response format/i
    )
    await expect(runRaw('brave', { web: { results: 'bad' } })).rejects.toThrow(
      /unexpected response format/i
    )
    await expect(runRaw('tavily', {})).rejects.toThrow(/unexpected response format/i)
    await expect(runRaw('exa', { results: 'bad' })).rejects.toThrow(/unexpected response format/i)
    await expect(runRaw('searxng', { data: [] })).rejects.toThrow(/unexpected response format/i)
    await expect(runRaw('searxng', { results: [{ title: 123 }] })).rejects.toThrow(
      /unexpected response format/i
    )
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
            port: addr.port,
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
