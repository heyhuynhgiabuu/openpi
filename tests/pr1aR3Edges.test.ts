import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDaemonMcpOAuthController } from '../daemon/rpc/mcpOAuthController'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import { executeAsyncMcpSignIn } from '../server/services/mcpOAuthAsync'
import { createInFlightSignIn } from '../server/services/mcpOAuthHelpers'
import { McpOAuthManager } from '../server/services/mcpOAuthManager'
import { McpOAuthStore } from '../server/services/mcpOAuthStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { setupMcpOAuthTestEnv } from './mcpOAuthTestEnv'

const oauthMocks = vi.hoisted(() => ({
  listenForLoopbackSignIn: vi.fn(),
  startMcpSignIn: vi.fn(),
  waitForLoopbackSignIn: vi.fn(),
  completeMcpSignIn: vi.fn(),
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
  }
})

import { McpSignInCancelledError, responseFromRedirectUrl } from '@earendil-works/pi-mcp/oauth'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1a R3 real-manager OAuth epoch regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    oauthMocks.listenForLoopbackSignIn.mockResolvedValue({
      callback: { close: vi.fn(async () => undefined) },
      redirectUrl: 'http://127.0.0.1:4399/callback',
    })
  })

  it('aborts stale epoch-0 docs on owner->operator->owner while keeping epoch-1 s0 alive and after 409', async () => {
    const env = await setupMcpOAuthTestEnv()
    try {
      const abortedServers: string[] = []
      oauthMocks.startMcpSignIn.mockImplementation(async (opts: { serverUrl: string }) => ({
        kind: 'redirect',
        authorizationUrl: 'https://auth.example.test/authorize?state=s1',
        redirectUrl: 'http://127.0.0.1:4399/callback',
        state: 's1',
        serverUrl: opts.serverUrl,
      }))
      oauthMocks.waitForLoopbackSignIn.mockImplementation(
        (opts: { authorization: { serverUrl?: string }; signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => {
              abortedServers.push(opts.authorization.serverUrl ?? '')
              reject(new McpSignInCancelledError())
            })
          })
      )
      expect((await env.rpc.dispatch('mcp.signIn', { name: 'docs' }, { deviceId: 1 })).status).toBe(
        200
      )
      env.sentEvents.length = 0

      env.controller.cancelDevice(1)
      expect((await env.rpc.dispatch('mcp.signIn', { name: 's0' }, { deviceId: 1 })).status).toBe(
        200
      )
      await vi.waitFor(() =>
        expect(env.manager.getInFlightOwnerByServerName('docs')).toBeUndefined()
      )
      expect(abortedServers).toEqual(['https://docs.example.test/mcp'])
      expect(env.manager.getInFlightOwnerByServerName('s0')).toBe('1')
      expect(
        env.sentEvents.filter((e) => (e.data as { serverName?: string }).serverName === 'docs')
      ).toEqual([])

      // Epoch-1 throwing 409 must still abort stale epoch-0 s0.
      env.controller.cancelDevice(1)
      env.connected.delete(1)
      expect((await env.rpc.dispatch('mcp.signIn', { name: 's1' }, { deviceId: 1 })).status).toBe(
        409
      )
      await vi.waitFor(() => expect(env.manager.getInFlightOwnerByServerName('s0')).toBeUndefined())
    } finally {
      await env.close()
    }
  })

  it('does not let stale epoch-0 suspended at isCipherAvailable() abort fresh epoch-1 docs', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-r3-')))
    tempDirs.push(root)
    const agentDir = path.join(root, 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: { docs: { type: 'http', url: 'https://docs.example.test/mcp' } },
      })
    )
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const sessionIndex = await SessionIndexStore.open(activeDb.db)
    let releaseCipher0!: () => void
    let gateCipher = false
    let cipherEntered = false
    const cipher: CredentialCipher = {
      isAvailable: async () => {
        if (gateCipher) {
          gateCipher = false
          cipherEntered = true
          await new Promise<void>((r) => {
            releaseCipher0 = r
          })
        }
        return true
      },
      encrypt: async (s) => Buffer.from(s, 'utf-8'),
      decrypt: async (b) => b.toString('utf-8'),
    }
    const manager = new McpOAuthManager(await McpOAuthStore.open(activeDb.db, cipher))
    gateCipher = true
    const ctrl = createDaemonMcpOAuthController({
      agentDir,
      dataDir: root,
      sessionIndex,
      host: {
        getMcpOAuth: async () => manager,
        reloadMcp: async () => undefined,
      } as DurableMainHost,
      hub: { hasGlobalDeviceClient: () => true, sendToDevice: () => undefined },
    })
    oauthMocks.startMcpSignIn.mockResolvedValue({
      kind: 'redirect',
      authorizationUrl: 'https://auth.example.test/authorize?state=st',
      redirectUrl: 'http://127.0.0.1:4399/callback',
      state: 'st',
    })
    oauthMocks.waitForLoopbackSignIn.mockImplementation(
      (opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => reject(new McpSignInCancelledError()))
        })
    )
    const signIn = new Map(ctrl.methods).get('mcp.signIn')
    if (!signIn) throw new Error('missing mcp.signIn')
    const staleCall = signIn.handler({ name: 'docs' }, { deviceId: 1 })
    await vi.waitFor(() => expect(cipherEntered).toBe(true))
    ctrl.cancelDevice(1)
    const freshRes = await signIn.handler({ name: 'docs' }, { deviceId: 1 })
    expect(freshRes).toMatchObject({ ok: true, pending: true })
    releaseCipher0()
    expect(await staleCall).toEqual({ ok: false, cancelled: true })
    expect(manager.getInFlightOwnerByServerName('docs')).toBe('1')
    ctrl.close()
    await manager.close()
  })

  it('rejects stale submitRedirectUrl and skips onAuthorized/reloadMcp/events when shouldAbort flips during completeMcpSignIn', async () => {
    const env = await setupMcpOAuthTestEnv()
    try {
      let stale = false
      const events: unknown[] = []
      const onAuthorized = vi.fn()
      const reloadMcp = vi.fn(async () => undefined)
      let releaseComplete!: () => void
      oauthMocks.startMcpSignIn.mockResolvedValueOnce({
        kind: 'redirect',
        authorizationUrl: 'https://auth.example.test/authorize?state=st2',
        redirectUrl: 'http://127.0.0.1:4399/callback',
        state: 'st2',
      })
      oauthMocks.waitForLoopbackSignIn.mockImplementationOnce(
        async (opts: {
          promptForRedirectUrl: (signal: AbortSignal) => Promise<string>
          authorization: { state: string; redirectUrl: string }
          signal: AbortSignal
        }) =>
          responseFromRedirectUrl(await opts.promptForRedirectUrl(opts.signal), opts.authorization)
      )
      oauthMocks.completeMcpSignIn.mockImplementationOnce(
        () => new Promise<void>((resolve) => (releaseComplete = resolve))
      )
      const { entry, resolveDone } = createInFlightSignIn(
        'docs',
        'https://docs.example.test/mcp',
        '1',
        () => stale
      )
      await executeAsyncMcpSignIn({
        entry,
        serverName: 'docs',
        canonicalUrl: 'https://docs.example.test/mcp',
        serverStore: {} as Parameters<typeof executeAsyncMcpSignIn>[0]['serverStore'],
        settings: {},
        shouldAbort: () => stale,
        reloadMcp,
        onAuthorized,
        onEvent: (e) => events.push(e),
        releaseEntry: () => undefined,
        resolveDone,
      })
      entry.resolveManualUrl?.('http://127.0.0.1:4399/callback?code=c&state=st2')
      await vi.waitFor(() => expect(oauthMocks.completeMcpSignIn).toHaveBeenCalledTimes(1))
      stale = true
      releaseComplete()
      await entry.done
      expect(onAuthorized).not.toHaveBeenCalled()
      expect(reloadMcp).not.toHaveBeenCalled()
      expect(events.filter((e) => (e as { type: string }).type !== 'auth')).toEqual([])

      oauthMocks.startMcpSignIn.mockResolvedValueOnce({
        kind: 'redirect',
        authorizationUrl: 'https://auth.example.test/authorize?state=st3',
        redirectUrl: 'http://127.0.0.1:4399/callback',
        state: 'st3',
      })
      oauthMocks.waitForLoopbackSignIn.mockImplementationOnce(
        (opts: { signal: AbortSignal }) =>
          new Promise((_r, rej) =>
            opts.signal.addEventListener('abort', () => rej(new McpSignInCancelledError()))
          )
      )
      let stale2 = false
      await env.manager.startAsyncSignIn(
        's1',
        { agentDir: path.join(env.root, 'agent'), cwd: null, workspaceTrusted: false, reloadMcp },
        { ownerId: '1', onEvent: () => undefined, shouldAbort: () => stale2 }
      )
      stale2 = true
      expect(
        env.manager.submitRedirectUrl('s1', 'http://127.0.0.1:4399/callback?code=c&state=st3', '1')
      ).toEqual({ kind: 'not_found' })
      await vi.waitFor(() => expect(env.manager.getInFlightOwnerByServerName('s1')).toBeUndefined())
    } finally {
      await env.close()
    }
  })
})
