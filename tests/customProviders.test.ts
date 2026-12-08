import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AuthContext } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it } from 'vitest'
import { loadCustomProviders } from '../electron/services/credentials/customProviders'

const dirs: string[] = []

function makeModelsFile(content: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'openpi-models-json-'))
  dirs.push(dir)
  const filePath = path.join(dir, 'models.json')
  writeFileSync(filePath, content, 'utf-8')
  return filePath
}

function makeAuthCtx(envMap: Record<string, string>): AuthContext {
  return {
    env: async (name) => envMap[name],
    fileExists: async () => false,
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('loadCustomProviders (models.json)', () => {
  it('loads valid custom providers with literal keys and $ENV_VAR resolution', async () => {
    const filePath = makeModelsFile(
      JSON.stringify({
        providers: {
          'my-proxy': {
            baseUrl: 'https://proxy.example.com/v1',
            api: 'openai-completions',
            apiKey: '$MY_PROXY_KEY',
            headers: { 'X-Tenant': '${MY_TENANT}' },
            models: [{ id: 'gpt-custom', name: 'GPT Custom', reasoning: true }],
          },
          ollama: {
            baseUrl: 'http://127.0.0.1:11434/v1',
            api: 'openai-completions',
            authHeader: false,
            models: [{ id: 'qwen2.5-coder' }],
          },
        },
      })
    )

    const loaded = loadCustomProviders(filePath)
    expect(loaded.diagnostics).toEqual([])
    expect(loaded.providers.map((p) => p.id).sort()).toEqual(['my-proxy', 'ollama'])

    const proxy = loaded.providers.find((p) => p.id === 'my-proxy')
    expect(proxy?.getModels().map((m) => m.id)).toEqual(['gpt-custom'])

    const auth = await proxy?.auth.apiKey?.resolve({
      ctx: makeAuthCtx({ MY_PROXY_KEY: 'secret-123', MY_TENANT: 'acme' }),
      signal: new AbortController().signal,
    })
    expect(auth).toEqual({
      auth: { apiKey: 'secret-123', headers: { 'X-Tenant': 'acme' } },
      source: 'MY_PROXY_KEY',
    })

    const ollama = loaded.providers.find((p) => p.id === 'ollama')
    const ollamaAuth = await ollama?.auth.apiKey?.resolve({
      ctx: makeAuthCtx({}),
      signal: new AbortController().signal,
    })
    expect(ollamaAuth).toEqual({ auth: { headers: undefined }, source: 'models.json' })
  })

  it('injects Authorization Bearer header when authHeader is true and warns on model-level $ENV_VAR', async () => {
    const filePath = makeModelsFile(
      JSON.stringify({
        providers: {
          gateway: {
            baseUrl: 'https://gw.example.com/v1',
            api: 'openai-completions',
            apiKey: 'gw-key',
            authHeader: true,
            models: [{ id: 'm1', headers: { 'X-Bad': '$MODEL_SECRET', 'X-Static': 'ok' } }],
          },
        },
      })
    )
    const loaded = loadCustomProviders(filePath)
    expect(loaded.diagnostics).toHaveLength(1)
    expect(loaded.diagnostics[0]?.message).toContain('provider.headers')
    const gw = loaded.providers[0]
    expect(gw?.getModels()[0]?.headers).toEqual({ 'X-Static': 'ok' })
    const auth = await gw?.auth.apiKey?.resolve({
      ctx: makeAuthCtx({}),
      signal: new AbortController().signal,
    })
    expect(auth?.auth.headers).toEqual({ Authorization: 'Bearer gw-key' })
  })

  it('supports header-only custom providers and preserves human-readable provider name', async () => {
    const filePath = makeModelsFile(
      JSON.stringify({
        providers: {
          'corp-gw': {
            name: 'Corporate Gateway',
            baseUrl: 'https://corp.example.com/v1',
            api: 'openai-completions',
            headers: { 'X-Corp-Token': '$CORP_TOKEN' },
            models: [{ id: 'corp-1' }],
          },
        },
      })
    )
    const loaded = loadCustomProviders(filePath)
    expect(loaded.diagnostics).toEqual([])
    const provider = loaded.providers[0]
    expect(provider?.name).toBe('Corporate Gateway')
    const auth = await provider?.auth.apiKey?.resolve({
      ctx: makeAuthCtx({ CORP_TOKEN: 'tok-999' }),
      signal: new AbortController().signal,
    })
    expect(auth).toEqual({
      auth: { headers: { 'X-Corp-Token': 'tok-999' } },
      source: 'models.json',
    })
  })

  it('rejects !command shell refs in apiKey and headers with warnings and never executes them', async () => {
    const filePath = makeModelsFile(
      JSON.stringify({
        providers: {
          unsafe: {
            baseUrl: 'https://api.example.com/v1',
            api: 'openai-completions',
            apiKey: '!echo pwned',
            headers: { Authorization: '!cat /etc/passwd', 'X-Safe': 'ok' },
            models: [{ id: 'm1' }],
          },
        },
      })
    )

    const loaded = loadCustomProviders(filePath)
    expect(loaded.diagnostics).toHaveLength(2)
    expect(loaded.diagnostics.every((d) => d.message.includes('!command'))).toBe(true)

    const provider = loaded.providers[0]
    const resolved = await provider?.auth.apiKey?.resolve({
      ctx: makeAuthCtx({}),
      signal: new AbortController().signal,
    })
    // Since apiKey was stripped and authHeader !== false, provider stays unconfigured unless safeStorage supplies a key.
    expect(resolved).toBeUndefined()
  })

  it('degrades malformed models.json to a secret-free warning without throwing', () => {
    const filePath = makeModelsFile('{"providers": {"x": {"apiKey": sk-secret-leak}}}')
    const loaded = loadCustomProviders(filePath)
    expect(loaded.providers).toEqual([])
    expect(loaded.diagnostics).toHaveLength(1)
    expect(loaded.diagnostics[0]?.message).not.toContain('sk-secret-leak')
  })
})
