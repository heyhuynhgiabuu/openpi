import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerWebToolsIpc } from '../electron/ipc/webTools'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { WebSearchStore } from '../electron/services/webSearchStore'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import { IPC } from '../src/lib/ipc'

type Handler = (_event: unknown, raw?: unknown) => Promise<unknown>

function createFakeIpcMain() {
  const handlers = new Map<string, Handler>()
  const ipcMain = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler)
    },
  } as unknown as IpcMain
  const invoke = async (channel: string, raw?: unknown): Promise<unknown> => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`Missing handler for ${channel}`)
    return handler({}, raw)
  }
  return { ipcMain, invoke }
}

function makeFakeCipher(): CredentialCipher {
  return {
    isAvailable: async () => true,
    encrypt: async (text) => Buffer.from(Buffer.from(text, 'utf8').toString('base64'), 'utf8'),
    decrypt: async (buf) => Buffer.from(buf.toString('utf8'), 'base64').toString('utf8'),
  }
}

describe('registerWebToolsIpc', () => {
  let tmpDir: string
  let unifiedDb: UnifiedDatabase
  let store: WebSearchStore

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-ipc-'))
    unifiedDb = await openUnifiedDatabase(path.join(tmpDir, 'openpi.sqlite'))
    const prefs = new Map<string, string>()
    store = await WebSearchStore.open(unifiedDb.db, makeFakeCipher(), {
      getPref: (k) => prefs.get(k) ?? null,
      setPref: (k, v) => {
        if (v === null) prefs.delete(k)
        else prefs.set(k, v)
      },
    })
  })

  afterEach(async () => {
    await unifiedDb.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns default disabled status when host is unavailable', async () => {
    const { ipcMain, invoke } = createFakeIpcMain()
    registerWebToolsIpc({ ipcMain, getDurableMainHost: () => null })

    expect(await invoke(IPC.GET_WEB_TOOLS_STATUS)).toEqual({
      fetchEnabled: true,
      search: {
        provider: 'none',
        configured: false,
        hasApiKey: false,
        searxngUrl: null,
        cipherAvailable: false,
      },
    })
    expect(
      await invoke(IPC.SAVE_WEB_SEARCH_CONFIG, { provider: 'brave', apiKey: 'secret-1' })
    ).toEqual({ ok: false, error: 'Host unavailable.' })
    expect(await invoke(IPC.CLEAR_WEB_SEARCH_CONFIG)).toEqual({
      ok: false,
      error: 'Host unavailable.',
    })
  })

  it('saves without echoing plaintext key, propagates reload errors, and clears cleanly', async () => {
    const reloadWebTools = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const fakeHost: Pick<DurableMainHost, 'getWebSearchStore' | 'reloadWebTools'> = {
      getWebSearchStore: async () => store,
      reloadWebTools,
    }
    const { ipcMain, invoke } = createFakeIpcMain()
    registerWebToolsIpc({
      ipcMain,
      getDurableMainHost: () => fakeHost as DurableMainHost,
    })

    const saved = await invoke(IPC.SAVE_WEB_SEARCH_CONFIG, {
      provider: 'brave',
      apiKey: 'brave-ipc-secret-value',
    })
    expect(reloadWebTools).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(saved)).not.toContain('brave-ipc-secret-value')
    expect(saved).toMatchObject({
      ok: true,
      status: {
        fetchEnabled: true,
        search: { provider: 'brave', configured: true, hasApiKey: true },
      },
    })

    reloadWebTools.mockRejectedValueOnce(new Error('reload failed'))
    const failed = await invoke(IPC.SAVE_WEB_SEARCH_CONFIG, {
      provider: 'brave',
      keepExistingKey: true,
    })
    expect(failed).toEqual({ ok: false, error: 'reload failed' })

    const cleared = await invoke(IPC.CLEAR_WEB_SEARCH_CONFIG)
    expect(reloadWebTools).toHaveBeenCalledTimes(3)
    expect(cleared).toMatchObject({
      ok: true,
      status: {
        fetchEnabled: true,
        search: { provider: 'none', configured: false, hasApiKey: false },
      },
    })
  })
})
