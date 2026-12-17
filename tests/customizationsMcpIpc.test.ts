import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerCustomizationsIpc } from '../electron/ipc/customizations'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import { IPC } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => Promise<unknown>

describe('customizations MCP IPC', () => {
  let agentDir: string

  beforeEach(() => {
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcp-ipc-'))
  })

  afterEach(() => {
    fs.rmSync(agentDir, { recursive: true, force: true })
  })

  function setup(confirmResult = true) {
    const handlers = new Map<string, IpcHandler>()
    const reloadMcp = vi.fn(async () => undefined)
    const confirmHighRiskMutation = vi.fn(
      async (_opts: { title: string; message: string; detail: string }) => confirmResult
    )
    registerCustomizationsIpc({
      // SAFETY: registerCustomizationsIpc only calls ipcMain.handle.
      ipcMain: {
        handle: vi.fn((ch: string, fn: IpcHandler) => handlers.set(ch, fn)),
      } as unknown as Parameters<typeof registerCustomizationsIpc>[0]['ipcMain'],
      getAgentDir: () => agentDir,
      getCwd: () => null,
      getCustomizationsHost: async () => await import('../electron/services/customizations'),
      // SAFETY: MCP IPC handlers only call reloadMcp on DurableMainHost.
      getDurableMainHost: () => ({ reloadMcp }) as unknown as DurableMainHost,
      isWorkspaceTrusted: () => false,
      confirmHighRiskMutation,
    })
    return { handlers, reloadMcp, confirmHighRiskMutation }
  }

  it('confirms stdio save with secret-free detail and cancels cleanly without writing', async () => {
    const { handlers, reloadMcp, confirmHighRiskMutation } = setup(false)
    const save = handlers.get(IPC.MCP_SAVE_SERVER)
    if (!save) throw new Error('Expected MCP_SAVE_SERVER handler')

    const res = await save(
      {},
      {
        transport: 'stdio',
        name: 'local_tool',
        command: 'npx',
        args: ['--secret-arg', 'super-secret'],
        env: { TOKEN: 'do-not-leak' },
      }
    )

    expect(res).toEqual({ ok: false, cancelled: true })
    expect(confirmHighRiskMutation).toHaveBeenCalledTimes(1)
    const detail = confirmHighRiskMutation.mock.calls[0]?.[0]?.detail ?? ''
    expect(detail).toContain('npx')
    expect(detail).not.toContain('super-secret')
    expect(detail).not.toContain('do-not-leak')
    expect(fs.existsSync(path.join(agentDir, 'mcp.json'))).toBe(false)
    expect(reloadMcp).not.toHaveBeenCalled()
  })

  it('saves HTTP server without native confirm, updates, reloads, and removes', async () => {
    const { handlers, reloadMcp, confirmHighRiskMutation } = setup(true)
    const save = handlers.get(IPC.MCP_SAVE_SERVER)
    const update = handlers.get(IPC.MCP_UPDATE_SERVER)
    const remove = handlers.get(IPC.MCP_REMOVE_SERVER)
    const reload = handlers.get(IPC.MCP_RELOAD)
    const getCustomizations = handlers.get(IPC.GET_CUSTOMIZATIONS)
    if (!save || !update || !remove || !reload || !getCustomizations) {
      throw new Error('Expected MCP IPC handlers')
    }

    await expect(
      save(
        {},
        {
          transport: 'http',
          name: 'docs',
          url: 'https://user:pass@docs.example.test/mcp?token=secret',
          headers: { Authorization: 'Bearer secret' },
        }
      )
    ).resolves.toEqual({ ok: true })
    expect(confirmHighRiskMutation).not.toHaveBeenCalled()
    expect(reloadMcp).toHaveBeenCalledTimes(1)

    // Works even when cwd === null (Welcome / SSH remote) and never leaks credentials
    const inv = (await getCustomizations({})) as {
      mcpStatus?: { servers: Array<{ name: string; origin?: string; enabled: boolean }> }
    }
    expect(inv.mcpStatus?.servers).toHaveLength(1)
    expect(inv.mcpStatus?.servers[0]).toMatchObject({
      name: 'docs',
      origin: 'https://docs.example.test',
      enabled: true,
    })
    expect(JSON.stringify(inv)).not.toContain('pass')
    expect(JSON.stringify(inv)).not.toContain('secret')

    await expect(update({}, { name: 'docs', enabled: false, exposure: 'direct' })).resolves.toEqual(
      { ok: true }
    )
    await expect(reload({})).resolves.toEqual({ ok: true })
    await expect(remove({}, { name: 'docs' })).resolves.toEqual({ ok: true })
    expect(reloadMcp).toHaveBeenCalledTimes(4)
  })
})
