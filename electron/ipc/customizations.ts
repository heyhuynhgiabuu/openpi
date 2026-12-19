import { shell, type IpcMain } from 'electron'
import type { CustomizationsInventory, McpMutationResult } from '../../src/lib/ipc'
import {
  customizationsInventorySchema,
  IPC,
  mcpMutationResultSchema,
  mcpOAuthServerRequestSchema,
  mcpRemoveServerRequestSchema,
  mcpSaveServerRequestSchema,
  mcpUpdateServerRequestSchema,
} from '../../src/lib/ipc'
import type * as CustomizationsHost from '../services/customizations'
import { readGlobalMcpStdioInfo } from '../services/mcpConfigRead'
import {
  removeGlobalMcpServer,
  saveGlobalMcpServer,
  updateGlobalMcpServer,
} from '../services/mcpConfigWrite'
import { redact } from '../services/secretRedact'
import type { DurableMainHost } from '../session/durableMainTypes'
import { registerWebToolsIpc } from './webTools'

interface ConfirmMutationOptions {
  title: string
  message: string
  detail: string
  localOnly?: boolean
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

function formatStdioConfirmDetail(info: {
  command: string
  args?: readonly string[]
  cwd?: string
  actionNote: string
}): string {
  const rawCmd = [info.command, ...(info.args ?? [])].join(' ')
  const scrubbed = redact(rawCmd)
  const bounded = scrubbed.length > 300 ? `${scrubbed.slice(0, 299)}…` : scrubbed
  const lines = [`Command: ${bounded}`]
  if (info.cwd?.trim()) lines.push(`Working dir: ${info.cwd.trim()}`)
  lines.push(info.actionNote)
  return lines.join('\n')
}

export function registerCustomizationsIpc(deps: CustomizationsIpcDeps): void {
  deps.ipcMain.handle(IPC.GET_CUSTOMIZATIONS, async (): Promise<CustomizationsInventory> => {
    const { discoverCustomizations } = await deps.getCustomizationsHost()
    const cwd = deps.getCwd()
    const oauthManager = await deps
      .getDurableMainHost?.()
      ?.getMcpOAuth?.()
      .catch(() => null)
    const oauthStatuses = oauthManager ? await oauthManager.listStatuses() : undefined
    const inventory = await discoverCustomizations({
      cwd,
      agentDir: deps.getAgentDir(),
      workspaceTrusted: cwd ? deps.isWorkspaceTrusted(cwd) : false,
      runtime: 'durable',
      oauthStatuses,
    })
    return customizationsInventorySchema.parse(inventory)
  })

  deps.ipcMain.handle(
    IPC.MCP_SAVE_SERVER,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const input = mcpSaveServerRequestSchema.parse(raw)
      if (input.transport === 'stdio') {
        const approved = await deps.confirmHighRiskMutation({
          title: 'Add local MCP server',
          message: `Allow OpenPi to run MCP server "${input.name}"?`,
          detail: formatStdioConfirmDetail({
            command: input.command,
            args: input.args,
            cwd: input.cwd,
            actionNote:
              'This will be saved to ~/.pi/agent/mcp.json and run as a local process when enabled.',
          }),
          localOnly: true,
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
        const existing = readGlobalMcpStdioInfo(deps.getAgentDir(), input.name)
        if (existing && !existing.active) {
          const nextEnabled = input.enabled ?? existing.enabled
          const nextExposure = input.exposure ?? existing.exposure
          if (nextEnabled && nextExposure !== 'hidden') {
            const approved = await deps.confirmHighRiskMutation({
              title: 'Enable local MCP server',
              message: `Allow OpenPi to run MCP server "${input.name}"?`,
              detail: formatStdioConfirmDetail({
                command: existing.command,
                args: existing.args,
                cwd: existing.cwd,
                actionNote: 'This will start the local process configured in ~/.pi/agent/mcp.json.',
              }),
              localOnly: true,
            })
            if (!approved) return mcpMutationResultSchema.parse({ ok: false, cancelled: true })
          }
        }
        if (input.enabled === false) {
          const oauthManager = await deps
            .getDurableMainHost?.()
            ?.getMcpOAuth?.()
            .catch(() => null)
          oauthManager?.cancelSignIn(input.name)
        }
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
        const oauthManager = await deps
          .getDurableMainHost?.()
          ?.getMcpOAuth?.()
          .catch(() => null)
        oauthManager?.cancelSignIn(name)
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
      await deps.getDurableMainHost?.()?.reloadMcp({ forceWorkspaces: true })
      return mcpMutationResultSchema.parse({ ok: true })
    } catch (error) {
      return errorResult(error)
    }
  })

  deps.ipcMain.handle(
    IPC.MCP_OAUTH_SIGN_IN,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const { name } = mcpOAuthServerRequestSchema.parse(raw)
      const host = deps.getDurableMainHost?.()
      if (!host) return mcpMutationResultSchema.parse({ ok: false, error: 'Host unavailable.' })
      try {
        const oauthManager = await host.getMcpOAuth()
        const cwd = deps.getCwd()
        return mcpMutationResultSchema.parse(
          await oauthManager.signIn(name, {
            agentDir: deps.getAgentDir(),
            cwd,
            workspaceTrusted: cwd ? deps.isWorkspaceTrusted(cwd) : false,
            openExternal: (url) => shell.openExternal(url),
            reloadMcp: (opts) => host.reloadMcp(opts),
          })
        )
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  deps.ipcMain.handle(
    IPC.MCP_OAUTH_CANCEL_SIGN_IN,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const { name } = mcpOAuthServerRequestSchema.parse(raw)
      const oauthManager = await deps
        .getDurableMainHost?.()
        ?.getMcpOAuth?.()
        .catch(() => null)
      oauthManager?.cancelSignIn(name)
      return mcpMutationResultSchema.parse({ ok: true })
    }
  )

  deps.ipcMain.handle(
    IPC.MCP_OAUTH_SIGN_OUT,
    async (_event, raw: unknown): Promise<McpMutationResult> => {
      const { name } = mcpOAuthServerRequestSchema.parse(raw)
      const host = deps.getDurableMainHost?.()
      if (!host) return mcpMutationResultSchema.parse({ ok: false, error: 'Host unavailable.' })
      try {
        const oauthManager = await host.getMcpOAuth()
        const cwd = deps.getCwd()
        return mcpMutationResultSchema.parse(
          await oauthManager.signOut(name, {
            agentDir: deps.getAgentDir(),
            cwd,
            workspaceTrusted: cwd ? deps.isWorkspaceTrusted(cwd) : false,
            reloadMcp: (opts) => host.reloadMcp(opts),
          })
        )
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  registerWebToolsIpc({
    ipcMain: deps.ipcMain,
    getDurableMainHost: deps.getDurableMainHost,
  })
}
