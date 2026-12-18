import { describe, expect, it, vi } from 'vitest'
import { registerSearchIpc } from '../electron/ipc/search'
import { IPC } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => unknown

describe('search IPC cwd authorization', () => {
  it('uses main-owned cwd for FFF_FILE_SEARCH', async () => {
    const handlers = new Map<string, IpcHandler>()
    const searchLocalFiles = vi.fn(async () => [])
    const grepLocalFiles = vi.fn(async () => [])
    registerSearchIpc({
      ipcMain: {
        handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
      } as unknown as Parameters<typeof registerSearchIpc>[0]['ipcMain'],
      getCwd: () => '/main-owned',
      searchLocalFiles,
      grepLocalFiles,
    })
    const handler = handlers.get(IPC.FFF_FILE_SEARCH)
    if (!handler) throw new Error('Expected FFF_FILE_SEARCH handler')

    await handler({}, { query: 'file', pageSize: 20, cwd: '/renderer-controlled' })

    expect(searchLocalFiles).toHaveBeenCalledWith('/main-owned', 'file', 20)
    expect(grepLocalFiles).not.toHaveBeenCalled()
  })

  it('uses main-owned cwd for FFF_GREP via async workspace grep', async () => {
    const handlers = new Map<string, IpcHandler>()
    const grepLocalFiles = vi.fn(async () => [])
    registerSearchIpc({
      ipcMain: {
        handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
      } as unknown as Parameters<typeof registerSearchIpc>[0]['ipcMain'],
      getCwd: () => '/main-owned',
      grepLocalFiles,
    })
    const handler = handlers.get(IPC.FFF_GREP)
    if (!handler) throw new Error('Expected FFF_GREP handler')

    await handler({}, { query: 'needle', cwd: '/renderer-controlled' })

    expect(grepLocalFiles).toHaveBeenCalledWith('/main-owned', 'needle', expect.any(Object))
  })
})
