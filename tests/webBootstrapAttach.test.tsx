import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebBootstrap } from '../src/components/web/WebBootstrap'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { createAttachTokenController } from '../electron/services/daemonAttachTokenStore'
import { localAttachTokenPath } from '../daemon/localAttach'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  delete window.openpiAttach
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('WebBootstrap attach bridge', () => {
  it('never touches localStorage when window.openpiAttach is present and shows local-socket message', async () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem')
    const setSpy = vi.spyOn(Storage.prototype, 'setItem')
    const removeSpy = vi.spyOn(Storage.prototype, 'removeItem')
    const loadToken = vi.fn(async () => null)
    window.openpiAttach = {
      isLocalSocket: true,
      loadToken,
      saveToken: vi.fn(async () => undefined),
      clearToken: vi.fn(async () => undefined),
    }

    const { unmount } = render(() => <WebBootstrap />)
    try {
      await vi.waitFor(() =>
        expect(screen.getByText(/Local attach token is missing or unreadable/i)).toBeTruthy()
      )
      expect(loadToken).toHaveBeenCalledTimes(1)
      expect(getSpy.mock.calls.some(([k]) => k === 'openpi:web:deviceToken')).toBe(false)
      expect(setSpy.mock.calls.some(([k]) => k === 'openpi:web:deviceToken')).toBe(false)
      expect(removeSpy.mock.calls.some(([k]) => k === 'openpi:web:deviceToken')).toBe(false)
    } finally {
      unmount()
    }
  })

  it('ignores stale loadToken resolution after unpair or pairing completes', async () => {
    const pendingLoad = createDeferred<string | null>()
    const saveToken = vi.fn(async () => undefined)
    const clearToken = vi.fn(async () => undefined)
    let authHeaderSeen: string | null = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        if (url.endsWith('/api/pair')) {
          return new Response(JSON.stringify({ deviceToken: 'fresh-pair-token' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.endsWith('/api/health')) {
          authHeaderSeen = headers.get('authorization')
          return new Response(JSON.stringify({ error: 'stop' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })
    )
    window.openpiAttach = {
      isLocalSocket: false,
      loadToken: () => pendingLoad.promise,
      saveToken,
      clearToken,
    }

    const { unmount } = render(() => <WebBootstrap />)
    unmount()
    pendingLoad.resolve('stale-token-after-unmount')
    await Promise.resolve()
    expect(saveToken).not.toHaveBeenCalled()
    expect(authHeaderSeen).toBeNull()

    // Also verify 401 -> unpair clears via attach.clearToken and fresh pair saves via attach.saveToken.
    const load2 = vi.fn(async () => 'revoked-token')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        if (url.endsWith('/api/health')) {
          authHeaderSeen = headers.get('authorization')
          if (authHeaderSeen === 'Bearer revoked-token') {
            return new Response(JSON.stringify({ error: 'unauthorized' }), {
              status: 401,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response(JSON.stringify({ error: 'post_pair_check' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.endsWith('/api/pair')) {
          return new Response(
            JSON.stringify({ deviceToken: 'new-token-123', deviceName: 'Desktop' }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          )
        }
        return new Response(JSON.stringify({}), { status: 200 })
      })
    )
    window.openpiAttach = { isLocalSocket: true, loadToken: load2, saveToken, clearToken }
    const mounted = render(() => <WebBootstrap />)
    try {
      await vi.waitFor(() => expect(clearToken).toHaveBeenCalledTimes(1))
      const input = await screen.findByLabelText(/6-digit pairing code/i)
      fireEvent.input(input, { target: { value: '123456' } })
      flush()
      fireEvent.click(screen.getByRole('button', { name: 'Pair device' }))
      await vi.waitFor(() => expect(saveToken).toHaveBeenCalledWith('new-token-123'))
      await vi.waitFor(() => expect(authHeaderSeen).toBe('Bearer new-token-123'))
    } finally {
      mounted.unmount()
    }
  })
})

describe('createAttachTokenController', () => {
  it('fails closed in memory only when safeStorage is unavailable and never writes plaintext', async () => {
    const userDataDir = makeTempDir('openpi-att-store-')
    const unavailableCipher: CredentialCipher = {
      isAvailable: async () => false,
      encrypt: async () => {
        throw new Error('unavailable')
      },
      decrypt: async () => {
        throw new Error('unavailable')
      },
    }
    const ctrl = createAttachTokenController({
      targetKey: 'https://mini.tailnet.ts.net',
      userDataDir,
      cipher: unavailableCipher,
    })
    await ctrl.saveToken('ephemeral-secret')
    expect(await ctrl.loadToken()).toBe('ephemeral-secret')
    expect(fs.existsSync(path.join(userDataDir, 'attach-tokens.json'))).toBe(false)
    await ctrl.clearToken()
    expect(await ctrl.loadToken()).toBeNull()
  })

  it('never overwrites or deletes daemon local-attach.token on saveToken/clearToken', async () => {
    const dataDir = makeTempDir('openpi-att-local-')
    const tokenPath = localAttachTokenPath(dataDir)
    const original = 'Z'.repeat(43)
    fs.writeFileSync(tokenPath, `${original}\n`, { mode: 0o600 })
    const ctrl = createAttachTokenController({
      targetKey: `unix:${path.join(dataDir, 'openpi.sock')}`,
      userDataDir: dataDir,
      localTokenPath: tokenPath,
      cipher: {
        isAvailable: async () => false,
        encrypt: async () => Buffer.alloc(0),
        decrypt: async () => '',
      },
    })
    expect(await ctrl.loadToken()).toBe(original)
    await ctrl.saveToken('replacement-in-memory')
    expect(await ctrl.loadToken()).toBe('replacement-in-memory')
    expect(fs.readFileSync(tokenPath, 'utf8').trim()).toBe(original)
    await ctrl.clearToken()
    expect(await ctrl.loadToken()).toBeNull()
    expect(fs.existsSync(tokenPath)).toBe(true)
    expect(fs.readFileSync(tokenPath, 'utf8').trim()).toBe(original)
    // Deleting the daemon file must not make reload forget a manually paired token.
    await ctrl.saveToken('replacement-after-delete')
    fs.unlinkSync(tokenPath)
    expect(await ctrl.loadToken()).toBe('replacement-after-delete')
  })

  it('refuses symlinked attach-tokens.json on saveToken and keeps existing target intact', async () => {
    if (process.platform === 'win32') return
    const userDataDir = makeTempDir('openpi-att-sym-')
    const decoy = path.join(userDataDir, 'decoy.json')
    fs.writeFileSync(decoy, '{"other":"keep"}\n', { mode: 0o600 })
    fs.symlinkSync(decoy, path.join(userDataDir, 'attach-tokens.json'))
    const ctrl = createAttachTokenController({
      targetKey: 'https://mini.tailnet.ts.net',
      userDataDir,
      cipher: {
        isAvailable: async () => true,
        encrypt: async (p) => Buffer.from(p, 'utf8'),
        decrypt: async (c) => c.toString('utf8'),
      },
    })
    await expect(ctrl.saveToken('new-secret')).rejects.toThrow(/regular file/i)
    expect(await ctrl.loadToken()).toBeNull()
    expect(fs.readFileSync(decoy, 'utf8')).toBe('{"other":"keep"}\n')
  })
})
