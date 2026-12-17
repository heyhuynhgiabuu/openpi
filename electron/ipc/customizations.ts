import type { IpcMain } from 'electron'
import type { CustomizationsInventory, McpMutationResult } from '../../src/lib/ipc'
import {
  customizationsInventorySchema,
  IPC,
  mcpMutationResultSchema,
  mcpRemoveServerRequestSchema,
  mcpSaveServerRequestSchema,
  mcpUpdateServerRequestSchema,
} from '../../src/lib/ipc'
import type * as CustomizationsHost from '../services/customizations'
import {
  removeGlobalMcpServer,
  saveGlobalMcpServer,
  updateGlobalMcpServer,
} from '../services/mcpConfigWrite'
import type { DurableMainHost } from '../session/durableMainTypes'

interface ConfirmMutationOptions {
  title: string
  message: string
  detail: string
}

interface CustomizationsIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getCwd: () => string | null
  getCustomizationsHost: () => Promise<typeof CustomizationsHost>
  getDurableMainHost?: () => DurableMainHost | null
  isWorkspaceTrusted: (cwd: string) => boolean
  confirmHighRiskMutation: (options: ConfirmMutationOptions) => Promise<boolean>
}

function errorResult(error: unknown): McpMutationResult {
  return mcpMutationResultSchema.parse({
    ok: false,
    error: error instanceof Error ? error.message : 'MCP configuration update failed.',
  })
}

export function registerCustomizationsIpc(deps: CustomizationsIpcDeps): void {
  deps.ipcMain.handle(IPC.GET_CUSTOMIZATIONS, async (): Promise<CustomizationsInventory> => {
    const { discoverCustomizations } = await deps.getCustomizationsHost()
    const cwd = deps.getCwd()
    const inventory = await discoverCustomizations({
      cwd,
      agentDir: deps.getAgentDir(),
      workspaceTrusted: cwd ? deps.isWorkspaceTrusted(cwd) : false,
      runtime: 'durable',
    })
    return customizationsInventorySchema.parse(inventory)
  })

  deps.ipcMain.handle(
    IPC.MCP_SAVE_SERVER,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const input = mcpSaveServerRequestSchema.parse(raw)
      if (input.transport === 'stdio' && input.enabled !== false) {
        // Secret hygiene: only server name and command cross the confirmation bridge (never args/env).
        const approved = await deps.confirmHighRiskMutation({
          title: 'Add local MCP server',
          message: `Allow OpenPi to run MCP server "${input.name}"?`,
          detail: `Command: ${input.command}\nThis will be saved to ~/.pi/agent/mcp.json and started as a local process.`,
        })
        if (!approved) return mcpMutationResultSchema.parse({ ok: false, cancelled: true })
      }
      try {
        await saveGlobalMcpServer(deps.getAgentDir(), input)
        await deps.getDurableMainHost?.()?.reloadMcp()
        return mcpMutationResultSchema.parse({ ok: true })
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  deps.ipcMain.handle(
    IPC.MCP_UPDATE_SERVER,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const input = mcpUpdateServerRequestSchema.parse(raw)
      try {
        await updateGlobalMcpServer(deps.getAgentDir(), input)
        await deps.getDurableMainHost?.()?.reloadMcp()
        return mcpMutationResultSchema.parse({ ok: true })
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  deps.ipcMain.handle(
    IPC.MCP_REMOVE_SERVER,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const { name } = mcpRemoveServerRequestSchema.parse(raw)
      try {
        await removeGlobalMcpServer(deps.getAgentDir(), name)
        await deps.getDurableMainHost?.()?.reloadMcp()
        return mcpMutationResultSchema.parse({ ok: true })
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  deps.ipcMain.handle(IPC.MCP_RELOAD, async (): Promise<McpMutationResult> => {
    try {
      await deps.getDurableMainHost?.()?.reloadMcp()
      return mcpMutationResultSchema.parse({ ok: true })
    } catch (error) {
      return errorResult(error)
    }
  })
}
