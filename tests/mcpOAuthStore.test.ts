import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { McpOAuthStore } from '../electron/services/mcpOAuthStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

function makeFakeCipher(available = true) {
  let isAvail = available
  const decrypt = vi.fn(async (buf: Buffer) => {
    if (!isAvail) throw new Error('safeStorage unavailable')
    return Buffer.from(buf.toString('utf-8'), 'base64').toString('utf-8')
  })
  const encrypt = vi.fn(async (text: string) => {
    if (!isAvail) throw new Error('safeStorage unavailable')
    return Buffer.from(Buffer.from(text, 'utf-8').toString('base64'), 'utf-8')
  })
  const cipher: CredentialCipher = {
    isAvailable: async () => isAvail,
    encrypt,
    decrypt,
  }
  return { cipher, decrypt, encrypt, setAvailable: (v: boolean) => (isAvail = v) }
}

describe('McpOAuthStore', () => {
  let tmpDir: string
  let unifiedDb: UnifiedDatabase

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-oauth-store-'))
    unifiedDb = await openUnifiedDatabase(path.join(tmpDir, 'openpi.sqlite'))
  })

  afterEach(async () => {
    await unifiedDb.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('normalizes bare-origin, :443, and uppercase-host URLs to the same canonical key', async () => {
    const { cipher, decrypt } = makeFakeCipher(true)
    const store = await McpOAuthStore.open(unifiedDb.db, cipher)

    await store.forServer('https://EXAMPLE.COM:443').save({
      serverUrl: 'https://EXAMPLE.COM:443',
      tokens: { access_token: 'tok-1', token_type: 'Bearer', refresh_token: 'ref-1' },
      tokensExpireAt: Date.now() + 60_000,
    })

    const loaded = await store.forServer('https://example.com/').load()
    expect(loaded?.tokens?.access_token).toBe('tok-1')
    expect(loaded?.serverUrl).toBe('https://example.com/')

    decrypt.mockClear()
    const meta = await store.listServerAuthMeta()
    expect(meta.get('https://example.com/')?.signedIn).toBe(true)
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('returns undefined for empty rows when safeStorage is unavailable, but fails closed for existing rows', async () => {
    const { cipher, setAvailable } = makeFakeCipher(false)
    const store = await McpOAuthStore.open(unifiedDb.db, cipher)

    // Non-OAuth HTTP server with no stored row still works when keychain is unavailable
    await expect(store.forServer('https://plain.example.test/mcp').load()).resolves.toBeUndefined()

    setAvailable(true)
    await store.forServer('https://auth.example.test/mcp').save({
      serverUrl: 'https://auth.example.test/mcp',
      tokens: { access_token: 'tok-2', token_type: 'Bearer' },
    })

    // Existing encrypted row fails closed when keychain becomes unavailable
    setAvailable(false)
    await expect(store.forServer('https://auth.example.test/mcp').load()).rejects.toThrow(
      'safeStorage unavailable'
    )
  })

  it('serializes clearServer with withRefreshLock so an in-flight refresh cannot resurrect signed-out tokens', async () => {
    const { cipher } = makeFakeCipher(true)
    const store = await McpOAuthStore.open(unifiedDb.db, cipher)
    const serverStore = store.forServer('https://mcp.example.test/mcp')

    let releaseRefresh: () => void = () => undefined
    const refreshEntered = new Promise<void>((resolve) => {
      void serverStore.withRefreshLock(async () => {
        resolve()
        await new Promise<void>((r) => {
          releaseRefresh = r
        })
        await serverStore.save({
          serverUrl: 'https://mcp.example.test/mcp',
          tokens: { access_token: 'rotated', token_type: 'Bearer' },
        })
      })
    })
    await refreshEntered

    const clearPromise = store.clearServer('https://mcp.example.test/mcp')
    releaseRefresh()
    await clearPromise

    await expect(serverStore.load()).resolves.toBeUndefined()
  })
})
