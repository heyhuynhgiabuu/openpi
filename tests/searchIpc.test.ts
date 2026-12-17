import { describe, expect, it, vi } from 'vitest'
import { registerSearchIpc } from '../electron/ipc/search'
import { IPC } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => unknown

describe('search IPC cwd authorization & lazy fffHost init', () => {
  it('uses main-owned cwd for FFF_FILE_SEARCH without initializing native fffHost', async () => {
    const handlers = new Map<string, IpcHandler>()
    const ensureFffInitialized = vi.fn()
    const searchLocalFiles = vi.fn(async () => [])
    registerSearchIpc({
      ipcMain: {
        handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
      } as unknown as Parameters<typeof registerSearchIpc>[0]['ipcMain'],
      getCwd: () => '/main-owned',
      ensureFffInitialized,
      searchLocalFiles,
    })
    const handler = handlers.get(IPC.FFF_FILE_SEARCH)
    if (!handler) throw new Error('Expected FFF_FILE_SEARCH handler')

    await handler({}, { query: 'file', pageSize: 20, cwd: '/renderer-controlled' })

    expect(searchLocalFiles).toHaveBeenCalledWith('/main-owned', 'file', 20)
    expect(ensureFffInitialized).not.toHaveBeenCalled()
  })

  it('lazily initializes fffHost with main-owned cwd on FFF_GREP', async () => {
    const handlers = new Map<string, IpcHandler>()
    const fffGrep = vi.fn(async () => [])
    const ensureFffInitialized = vi.fn().mockResolvedValue({ fffGrep })
    registerSearchIpc({
      ipcMain: {
        handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
      } as unknown as Parameters<typeof registerSearchIpc>[0]['ipcMain'],
      getCwd: () => '/main-owned',
      ensureFffInitialized,
    })
    const handler = handlers.get(IPC.FFF_GREP)
    if (!handler) throw new Error('Expected FFF_GREP handler')

    await handler({}, { query: 'needle', cwd: '/renderer-controlled' })

    expect(ensureFffInitialized).toHaveBeenCalledWith('/main-owned')
    expect(fffGrep).toHaveBeenCalledWith('needle', expect.any(Object))
  })
})
