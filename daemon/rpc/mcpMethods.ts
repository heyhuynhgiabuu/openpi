import path from 'node:path'
import { z } from 'zod'
import { loadMcpFile, readGlobalMcpStdioInfo } from '../../electron/services/mcpConfigRead'
import {
  removeGlobalMcpServer,
  saveGlobalMcpServer,
  updateGlobalMcpServer,
} from '../../electron/services/mcpConfigWrite'
import {
  mcpMutationResultSchema,
  mcpOAuthServerRequestSchema,
  mcpRemoveServerRequestSchema,
  mcpSaveServerRequestSchema,
  mcpUpdateServerRequestSchema,
  type McpMutationResult,
} from '../../src/lib/ipc'
import { scrubStdioCommand } from '../../src/lib/mcpStdioScrub'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { createRpcBuilders, resolveOptionalWorkspace, type ConfigRpcDeps } from './configMethods'
import { RpcError, type RpcMethodSpec } from './types'

export interface McpRpcDeps extends ConfigRpcDeps {
  readonly onAudit?: (line: string) => void
}

function errorResult(error: unknown): McpMutationResult {
  return mcpMutationResultSchema.parse({
    ok: false,
    error: error instanceof Error ? error.message : 'MCP configuration update failed.',
  })
}

export function buildMcpRpcMethods(deps: McpRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  const { mutate } = createRpcBuilders()

  return [
    [
      'mcp.getStdioConfirmInfo',
      mutate(mcpRemoveServerRequestSchema, ({ name }) => {
        const info = readGlobalMcpStdioInfo(deps.agentDir, name)
        if (!info) return null
        const command = scrubStdioCommand(info.command, info.args)
        return info.cwd ? { name, command, cwd: info.cwd } : { name, command }
      }),
    ],
    [
      'mcp.saveServer',
      mutate(mcpSaveServerRequestSchema, async (input, context): Promise<McpMutationResult> => {
        try {
          await saveGlobalMcpServer(deps.agentDir, input)
          await deps.host.reloadMcp()
          deps.onAudit?.(
            `[openpi:daemon:mcp] save server="${input.name}" transport=${input.transport} device=#${context.deviceId}`
          )
          return mcpMutationResultSchema.parse({ ok: true })
        } catch (error) {
          return errorResult(error)
        }
      }),
    ],
    [
      'mcp.updateServer',
      mutate(mcpUpdateServerRequestSchema, async (input, context): Promise<McpMutationResult> => {
        try {
          const loaded = loadMcpFile(path.join(deps.agentDir, 'mcp.json'), 'global', false, [])
          const transport =
            loaded.entries.find((entry) => entry.server.name === input.name)?.server.transport ??
            'unknown'
          if (input.enabled === false) {
            const oauthManager = await deps.host.getMcpOAuth().catch(() => null)
            const owner = oauthManager?.getInFlightOwnerByServerName(input.name)
            if (owner && owner !== String(context.deviceId)) {
              throw new RpcError(
                409,
                'sign_in_in_progress',
                'MCP sign-in is in progress on another device.'
              )
            }
            await oauthManager?.cancelSignInAndWait(input.name)
          }
          await updateGlobalMcpServer(deps.agentDir, input)
          await deps.host.reloadMcp()
          const fields = [
            input.enabled !== undefined ? `enabled=${String(input.enabled)}` : null,
            input.exposure !== undefined ? `exposure=${input.exposure}` : null,
          ]
            .filter(Boolean)
            .join(',')
          deps.onAudit?.(
            `[openpi:daemon:mcp] update server="${input.name}" transport=${transport} patch=${fields || 'none'} device=#${context.deviceId}`
          )
          return mcpMutationResultSchema.parse({ ok: true })
        } catch (error) {
          if (error instanceof RpcError) throw error
          return errorResult(error)
        }
      }),
    ],
    [
      'mcp.removeServer',
      mutate(
        mcpRemoveServerRequestSchema,
        async ({ name }, context): Promise<McpMutationResult> => {
          try {
            const oauthManager = await deps.host.getMcpOAuth().catch(() => null)
            const owner = oauthManager?.getInFlightOwnerByServerName(name)
            if (owner && owner !== String(context.deviceId)) {
              throw new RpcError(
                409,
                'sign_in_in_progress',
                'MCP sign-in is in progress on another device.'
              )
            }
            await oauthManager?.cancelSignInAndWait(name)
            await removeGlobalMcpServer(deps.agentDir, name)
            await deps.host.reloadMcp()
            deps.onAudit?.(
              `[openpi:daemon:mcp] remove server="${name}" device=#${context.deviceId}`
            )
            return mcpMutationResultSchema.parse({ ok: true })
          } catch (error) {
            if (error instanceof RpcError) throw error
            return errorResult(error)
          }
        }
      ),
    ],
    [
      'mcp.reload',
      mutate(z.object({}).strict(), async (_input, context): Promise<McpMutationResult> => {
        try {
          await deps.host.reloadMcp({ forceWorkspaces: true })
          deps.onAudit?.(`[openpi:daemon:mcp] reload device=#${context.deviceId}`)
          return mcpMutationResultSchema.parse({ ok: true })
        } catch (error) {
          return errorResult(error)
        }
      }),
    ],
    [
      'mcp.signOut',
      mutate(
        mcpOAuthServerRequestSchema.extend({ cwd: z.string().min(1).optional() }).strict(),
        async ({ name, cwd }, context): Promise<McpMutationResult> => {
          try {
            const safeCwd =
              cwd && isRemoteWorkspaceKey(cwd) ? null : await resolveOptionalWorkspace(deps, cwd)
            const oauthManager = await deps.host.getMcpOAuth()
            const actionCtx = {
              agentDir: deps.agentDir,
              cwd: safeCwd,
              workspaceTrusted: safeCwd ? deps.sessionIndex.isWorkspaceTrusted(safeCwd) : false,
              reloadMcp: (opts?: { forceWorkspaces?: boolean }) => deps.host.reloadMcp(opts),
            }
            const canonicalUrl = oauthManager.resolveCanonicalUrl(name, actionCtx)
            if (canonicalUrl) {
              const owner = oauthManager.getInFlightOwnerByCanonicalUrl(canonicalUrl)
              if (owner && owner !== String(context.deviceId)) {
                throw new RpcError(
                  409,
                  'sign_in_in_progress',
                  'MCP sign-in is in progress on another device.'
                )
              }
            }
            const result = mcpMutationResultSchema.parse(
              await oauthManager.signOut(name, actionCtx)
            )
            deps.onAudit?.(
              `[openpi:daemon:mcp] signOut server="${name}" ok=${String(result.ok)} device=#${context.deviceId}`
            )
            return result
          } catch (error) {
            if (error instanceof RpcError) throw error
            return errorResult(error)
          }
        }
      ),
    ],
  ]
}
