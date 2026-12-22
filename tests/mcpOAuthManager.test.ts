import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { McpOAuthManager } from '../electron/services/mcpOAuthManager'
import { McpOAuthStore } from '../electron/services/mcpOAuthStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

const oauthMocks = vi.hoisted(() => ({
  listenForLoopbackSignIn: vi.fn(),
  startMcpSignIn: vi.fn(),
  waitForLoopbackSignIn: vi.fn(),
  completeMcpSignIn: vi.fn(),
  createMcpAuthProvider: vi.fn(),
}))

vi.mock('@earendil-works/pi-mcp/oauth', async () => {
  const actual = await vi.importActual<typeof import('@earendil-works/pi-mcp/oauth')>(
    '@earendil-works/pi-mcp/oauth'
  )
  return {
    ...actual,
    listenForLoopbackSignIn: oauthMocks.listenForLoopbackSignIn,
    startMcpSignIn: oauthMocks.startMcpSignIn,
    waitForLoopbackSignIn: oauthMocks.waitForLoopbackSignIn,
    completeMcpSignIn: oauthMocks.completeMcpSignIn,
    createMcpAuthProvider: oauthMocks.createMcpAuthProvider,
  }
})

import { McpOAuthAuthorizationRequiredError } from '@earendil-works/pi-mcp/oauth'

function makeCipher(available = true) {
  let ok = available
  const cipher: CredentialCipher = {
    isAvailable: async () => ok,
    encrypt: async (s) => Buffer.from(s, 'utf-8'),
    decrypt: async (b) => b.toString('utf-8'),
  }
  return { cipher, setAvailable: (v: boolean) => (ok = v) }
}

describe('McpOAuthManager', () => {
  let tmpDir: string
  let agentDir: string
  let unifiedDb: UnifiedDatabase

  beforeEach(async () => {
    vi.clearAllMocks()
    tmpDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-oauth-mgr-')))
    agentDir = path.join(tmpDir, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    unifiedDb = await openUnifiedDatabase(path.join(tmpDir, 'openpi.sqlite'))
  })

  afterEach(async () => {
    await unifiedDb.close()
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('skips OAuth for static Authorization header HTTP servers', async () => {
    const store = await McpOAuthStore.open(unifiedDb.db, makeCipher(true).cipher)
    const manager = new McpOAuthManager(store)

    const provider = manager.createAuthProvider({
      name: 'static_srv',
      transport: 'http',
      url: 'https://static.example.test/mcp',
      headers: { Authorization: 'Bearer fixed' },
      enabled: true,
      exposure: 'codemode',
      timeoutMs: 60_000,
    })
    expect(provider).toBeUndefined()
  })

  it('keeps status signed_in after successful 401 refresh, and marks sign_in_required on McpOAuthAuthorizationRequiredError', async () => {
    const store = await McpOAuthStore.open(unifiedDb.db, makeCipher(true).cipher)
    const url = 'https://oauth.example.test/mcp'
    await store.forServer(url).save({
      serverUrl: url,
      tokens: { access_token: 'old', token_type: 'Bearer', refresh_token: 'ref' },
    })

    let shouldFailAuth = false
    oauthMocks.createMcpAuthProvider.mockImplementation(
      (opts: { onChallenge: (c: { scope?: string }) => void }) => ({
        token: async () => 'old',
        onUnauthorized: async () => {
          opts.onChallenge({ scope: 'read' })
          if (shouldFailAuth) throw new McpOAuthAuthorizationRequiredError()
        },
        settled: async () => undefined,
      })
    )

    const manager = new McpOAuthManager(store)
    const provider = manager.createAuthProvider({
      name: 'oauth_srv',
      transport: 'http',
      url,
      headers: {},
      enabled: true,
      exposure: 'codemode',
      timeoutMs: 60_000,
    })
    if (!provider) throw new Error('Expected auth provider')

    // Successful auto-refresh must NOT flip status to sign_in_required
    await provider.onUnauthorized?.({
      response: new Response(null, { status: 401 }),
      serverUrl: new URL(url),
      fetch: globalThis.fetch,
      token: 'old',
    })
    expect((await manager.listStatuses()).get(url)).toBe('signed_in')

    // McpOAuthAuthorizationRequiredError (e.g. insufficient_scope) overrides has_tokens
    shouldFailAuth = true
    await expect(
      provider.onUnauthorized?.({
        response: new Response(null, { status: 401 }),
        serverUrl: new URL(url),
        fetch: globalThis.fetch,
        token: 'old',
      })
    ).rejects.toThrow(McpOAuthAuthorizationRequiredError)
    expect((await manager.listStatuses()).get(url)).toBe('sign_in_required')
  })

  it('fails fast when safeStorage unavailable, rejects unsafe redirect URLs, and completes valid loopback sign-in + sign-out', async () => {
    const { cipher, setAvailable } = makeCipher(false)
    const store = await McpOAuthStore.open(unifiedDb.db, cipher)
    const manager = new McpOAuthManager(store)
    const url = 'https://oauth.example.test/mcp'
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          docs: { type: 'http', url, oauth: { clientId: 'cid', clientSecret: 'my-opaque-secret' } },
        },
      })
    )

    const reloadMcp = vi.fn(async () => undefined)
    const openExternal = vi.fn(async () => undefined)

    // 1. Fail fast when cipher unavailable (before loopback/browser)
    const failRes = await manager.signIn('docs', {
      agentDir,
      cwd: null,
      workspaceTrusted: false,
      openExternal,
      reloadMcp,
    })
    expect(failRes.ok).toBe(false)
    expect(oauthMocks.listenForLoopbackSignIn).not.toHaveBeenCalled()

    // 2. Reject unsafe cleartext non-loopback redirect URL
    setAvailable(true)
    const closeCallback = vi.fn(async () => undefined)
    oauthMocks.listenForLoopbackSignIn.mockResolvedValue({
      callback: { close: closeCallback },
      redirectUrl: 'http://127.0.0.1:4321/callback',
    })
    oauthMocks.startMcpSignIn.mockResolvedValueOnce({
      kind: 'redirect',
      authorizationUrl: 'http://evil.example.test/authorize',
      redirectUrl: 'http://127.0.0.1:4321/callback',
      state: 'st1',
    })
    const unsafeRes = await manager.signIn('docs', {
      agentDir,
      cwd: null,
      workspaceTrusted: false,
      openExternal,
      reloadMcp,
    })
    expect(unsafeRes).toEqual({
      ok: false,
      error: 'Authorization server returned an unsafe redirect URL (HTTPS required).',
    })
    expect(openExternal).not.toHaveBeenCalled()
    expect(closeCallback).toHaveBeenCalledTimes(1)

    // 3. Valid HTTPS redirect completes sign-in and calls reloadMcp({ forceWorkspaces: true })
    oauthMocks.startMcpSignIn.mockResolvedValueOnce({
      kind: 'redirect',
      authorizationUrl: 'https://auth.example.test/authorize?state=st2',
      redirectUrl: 'http://127.0.0.1:4321/callback',
      state: 'st2',
    })
    oauthMocks.waitForLoopbackSignIn.mockResolvedValueOnce({ code: 'abc', state: 'st2' })
    oauthMocks.completeMcpSignIn.mockImplementationOnce(async () => {
      await store.forServer(url).save({
        serverUrl: url,
        tokens: { access_token: 'fresh-tok', token_type: 'Bearer' },
      })
    })
    const okRes = await manager.signIn('docs', {
      agentDir,
      cwd: null,
      workspaceTrusted: false,
      openExternal,
      reloadMcp,
    })
    expect(okRes).toEqual({ ok: true })
    expect(openExternal).toHaveBeenCalledWith('https://auth.example.test/authorize?state=st2')
    expect(reloadMcp).toHaveBeenCalledWith({ forceWorkspaces: true })
    expect((await manager.listStatuses()).get(url)).toBe('signed_in')

    // 4. Sign out clears tokens and reloads workspaces
    const outRes = await manager.signOut('docs', {
      agentDir,
      cwd: null,
      workspaceTrusted: false,
      reloadMcp,
    })
    expect(outRes).toEqual({ ok: true })
    expect(reloadMcp).toHaveBeenCalledTimes(2)
    expect((await manager.listStatuses()).get(url)).toBeUndefined()
  })

  it('drops released auth providers from activeProviders so close() only settles active ones', async () => {
    const store = await McpOAuthStore.open(unifiedDb.db, makeCipher(true).cipher)
    const settledA = vi.fn(async () => undefined)
    const settledB = vi.fn(async () => undefined)
    oauthMocks.createMcpAuthProvider
      .mockReturnValueOnce({ token: async () => undefined, settled: settledA })
      .mockReturnValueOnce({ token: async () => undefined, settled: settledB })

    const manager = new McpOAuthManager(store)
    const makeServer = (name: string) => ({
      name,
      transport: 'http' as const,
      url: `https://${name}.example.test/mcp`,
      headers: {},
      enabled: true,
      exposure: 'codemode' as const,
      timeoutMs: 60_000,
    })
    const providerA = manager.createAuthProvider(makeServer('alpha'))
    const providerB = manager.createAuthProvider(makeServer('beta'))
    if (!providerA || !providerB) throw new Error('Expected auth providers')

    manager.releaseAuthProvider(providerA)
    await manager.close()

    expect(settledA).not.toHaveBeenCalled()
    expect(settledB).toHaveBeenCalledTimes(1)
  })

  it('scrubs OAuth query strings and code/state/token params in sanitizeOAuthError', async () => {
    const { sanitizeOAuthError } = await import('../electron/services/mcpOAuthManager')
    const cleaned = sanitizeOAuthError(
      new Error(
        'Failed redirect https://auth.example.test/cb?code=secretCode&state=secretState access_token=tok123 client_secret=cs999'
      ),
      'custom-secret-val'
    )
    expect(cleaned).not.toContain('secretCode')
    expect(cleaned).not.toContain('secretState')
    expect(cleaned).not.toContain('tok123')
    expect(cleaned).not.toContain('cs999')
    expect(cleaned).toContain('https://auth.example.test/cb?[REDACTED]')
    expect(
      sanitizeOAuthError(new Error('leak custom-secret-val here'), 'custom-secret-val')
    ).not.toContain('custom-secret-val')
  })
})
