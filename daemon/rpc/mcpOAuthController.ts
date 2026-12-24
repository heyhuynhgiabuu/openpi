import { z } from 'zod'
import type { SseHub } from '../../server/remote/sse'
import type { DurableMainHost } from '../../server/session/durableMainTypes'
import type { SessionIndexStore } from '../../server/session/sessionIndex'
import {
  mcpCompleteSignInRequestSchema,
  mcpMutationResultSchema,
  mcpOAuthServerRequestSchema,
  mcpSignInResultSchema,
  type McpOAuthAuthEvent,
  type McpOAuthEvent,
} from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { createRpcBuilders, resolveOptionalWorkspace } from './configMethods'
import { RpcError, type RpcMethodSpec } from './types'

export interface DaemonMcpOAuthDeps {
  readonly agentDir: string
  readonly dataDir: string
  readonly sessionIndex: SessionIndexStore
  readonly host: Pick<DurableMainHost, 'getMcpOAuth' | 'reloadMcp'>
  readonly hub: Pick<SseHub, 'hasGlobalDeviceClient' | 'sendToDevice'>
  readonly onAudit?: (line: string) => void
}

export interface DaemonMcpOAuthController {
  readonly methods: ReadonlyArray<[string, RpcMethodSpec]>
  getPendingEventsForDevice(deviceId: number): ReadonlyArray<{ type: string; data: unknown }>
  cancelDevice(deviceId: number): void
  dropDevice(deviceId: number): void
  close(): void
}

const signInInputSchema = mcpOAuthServerRequestSchema
  .extend({ cwd: z.string().min(1).optional() })
  .strict()

const TERMINAL_REPLAY_TTL_MS = 5 * 60_000
const MAX_PENDING_TERMINALS = 64

function pendingKey(deviceId: number, serverName: string): string {
  return `${deviceId}:${serverName}`
}

export function createDaemonMcpOAuthController(deps: DaemonMcpOAuthDeps): DaemonMcpOAuthController {
  const { admin } = createRpcBuilders()
  const pendingAuthByKey = new Map<string, McpOAuthAuthEvent>()
  const recentTerminalByKey = new Map<string, { event: McpOAuthEvent; expiresAt: number }>()
  const revokedDevices = new Set<number>()
  const deviceEpoch = new Map<number, number>()
  const lastSignInAfterCancel = new Map<number, number>()

  const pruneExpiredTerminals = (now = Date.now()): void => {
    for (const [key, item] of recentTerminalByKey.entries()) {
      if (item.expiresAt <= now) recentTerminalByKey.delete(key)
    }
  }

  const deleteDevicePending = (deviceId: number): void => {
    const prefix = `${deviceId}:`
    for (const key of [...pendingAuthByKey.keys()]) {
      if (key.startsWith(prefix)) pendingAuthByKey.delete(key)
    }
    for (const key of [...recentTerminalByKey.keys()]) {
      if (key.startsWith(prefix)) recentTerminalByKey.delete(key)
    }
  }

  const methods: ReadonlyArray<[string, RpcMethodSpec]> = [
    [
      'mcp.signIn',
      admin(signInInputSchema, async ({ name, cwd }, context) => {
        if (revokedDevices.has(context.deviceId)) {
          return mcpSignInResultSchema.parse({ ok: false, cancelled: true })
        }
        const epoch = deviceEpoch.get(context.deviceId) ?? 0
        lastSignInAfterCancel.set(context.deviceId, epoch)
        const isStale = () =>
          revokedDevices.has(context.deviceId) || (deviceEpoch.get(context.deviceId) ?? 0) !== epoch
        if (!deps.hub.hasGlobalDeviceClient(context.deviceId)) {
          throw new RpcError(409, 'sse_not_connected', 'Live event stream is not connected')
        }
        const safeCwd =
          cwd && isRemoteWorkspaceKey(cwd) ? null : await resolveOptionalWorkspace(deps, cwd)
        if (isStale()) return mcpSignInResultSchema.parse({ ok: false, cancelled: true })
        recentTerminalByKey.delete(pendingKey(context.deviceId, name))
        const oauthManager = await deps.host.getMcpOAuth()
        if (isStale()) return mcpSignInResultSchema.parse({ ok: false, cancelled: true })
        const onEvent = (event: McpOAuthEvent): void => {
          const key = pendingKey(context.deviceId, event.serverName)
          if (isStale()) {
            pendingAuthByKey.delete(key)
            recentTerminalByKey.delete(key)
            return
          }
          if (event.type === 'auth') {
            recentTerminalByKey.delete(key)
            pendingAuthByKey.set(key, event)
            deps.hub.sendToDevice(context.deviceId, 'mcp_oauth_event', event)
            return
          }
          pendingAuthByKey.delete(key)
          if (deps.hub.hasGlobalDeviceClient(context.deviceId)) {
            recentTerminalByKey.delete(key)
            deps.hub.sendToDevice(context.deviceId, 'mcp_oauth_event', event)
            return
          }
          const now = Date.now()
          pruneExpiredTerminals(now)
          if (recentTerminalByKey.size >= MAX_PENDING_TERMINALS && !recentTerminalByKey.has(key)) {
            const oldest = recentTerminalByKey.keys().next().value
            if (oldest !== undefined) recentTerminalByKey.delete(oldest)
          }
          recentTerminalByKey.set(key, { event, expiresAt: now + TERMINAL_REPLAY_TTL_MS })
        }
        const result = await oauthManager.startAsyncSignIn(
          name,
          {
            agentDir: deps.agentDir,
            cwd: safeCwd,
            workspaceTrusted: safeCwd ? deps.sessionIndex.isWorkspaceTrusted(safeCwd) : false,
            reloadMcp: (opts) => deps.host.reloadMcp(opts),
          },
          {
            ownerId: String(context.deviceId),
            onEvent,
            shouldAbort: isStale,
          }
        )
        switch (result.kind) {
          case 'conflict':
            throw new RpcError(409, 'sign_in_in_progress', result.error)
          case 'too_many':
            throw new RpcError(409, 'too_many_sign_ins', result.error)
          case 'authorized':
            deps.onAudit?.(
              `[openpi:daemon:mcp] signIn server="${name}" status=authorized device=#${context.deviceId}`
            )
            return mcpSignInResultSchema.parse({ ok: true })
          case 'pending':
            deps.onAudit?.(
              `[openpi:daemon:mcp] signIn server="${name}" status=pending device=#${context.deviceId}`
            )
            return mcpSignInResultSchema.parse({
              ok: true,
              pending: true,
              authorizationUrl: result.authorizationUrl,
              redirectUrl: result.redirectUrl,
            })
          case 'cancelled':
            deps.onAudit?.(
              `[openpi:daemon:mcp] signIn server="${name}" status=cancelled device=#${context.deviceId}`
            )
            return mcpSignInResultSchema.parse({ ok: false, cancelled: true })
          case 'error':
            deps.onAudit?.(
              `[openpi:daemon:mcp] signIn server="${name}" status=error device=#${context.deviceId}`
            )
            return mcpSignInResultSchema.parse({ ok: false, error: result.error })
        }
      }),
    ],
    [
      'mcp.completeSignIn',
      admin(mcpCompleteSignInRequestSchema, async ({ name, redirectUrl }, context) => {
        const oauthManager = await deps.host.getMcpOAuth()
        const result = oauthManager.submitRedirectUrl(name, redirectUrl, String(context.deviceId))
        switch (result.kind) {
          case 'not_found':
            throw new RpcError(
              409,
              'no_active_sign_in',
              'No MCP sign-in is in progress for this server.'
            )
          case 'forbidden':
            throw new RpcError(403, 'forbidden', 'Sign-in belongs to another device.')
          case 'error':
            // Never log redirectUrl (contains OAuth code/state).
            deps.onAudit?.(
              `[openpi:daemon:mcp] completeSignIn server="${name}" ok=false device=#${context.deviceId}`
            )
            return mcpMutationResultSchema.parse({ ok: false, error: result.error })
          case 'ok':
            pendingAuthByKey.delete(pendingKey(context.deviceId, name))
            deps.onAudit?.(
              `[openpi:daemon:mcp] completeSignIn server="${name}" ok=true device=#${context.deviceId}`
            )
            return mcpMutationResultSchema.parse({ ok: true })
        }
      }),
    ],
    [
      'mcp.cancelSignIn',
      admin(mcpOAuthServerRequestSchema.strict(), async ({ name }, context) => {
        const oauthManager = await deps.host.getMcpOAuth()
        const outcome = oauthManager.cancelSignInForOwner(name, String(context.deviceId))
        if (outcome === 'forbidden') {
          throw new RpcError(403, 'forbidden', 'Sign-in belongs to another device.')
        }
        const key = pendingKey(context.deviceId, name)
        pendingAuthByKey.delete(key)
        recentTerminalByKey.delete(key)
        deps.onAudit?.(
          `[openpi:daemon:mcp] cancelSignIn server="${name}" device=#${context.deviceId}`
        )
        return mcpMutationResultSchema.parse({ ok: true })
      }),
    ],
  ]

  return {
    methods,
    getPendingEventsForDevice(deviceId: number) {
      const prefix = `${deviceId}:`
      const out: Array<{ type: string; data: unknown }> = []
      for (const [key, event] of pendingAuthByKey.entries()) {
        if (key.startsWith(prefix)) out.push({ type: 'mcp_oauth_event', data: event })
      }
      pruneExpiredTerminals()
      for (const [key, item] of [...recentTerminalByKey.entries()]) {
        if (!key.startsWith(prefix)) continue
        recentTerminalByKey.delete(key)
        out.push({ type: 'mcp_oauth_event', data: item.event })
      }
      return out
    },
    cancelDevice(deviceId: number): void {
      const targetEpoch = (deviceEpoch.get(deviceId) ?? 0) + 1
      deviceEpoch.set(deviceId, targetEpoch)
      deleteDevicePending(deviceId)
      void deps.host
        .getMcpOAuth()
        .then((manager) => {
          if (revokedDevices.has(deviceId)) return
          if ((deviceEpoch.get(deviceId) ?? 0) !== targetEpoch) return
          if ((lastSignInAfterCancel.get(deviceId) ?? -1) >= targetEpoch) return
          manager.cancelSignInsByOwner(String(deviceId))
        })
        .catch(() => undefined)
    },
    dropDevice(deviceId: number): void {
      deviceEpoch.set(deviceId, (deviceEpoch.get(deviceId) ?? 0) + 1)
      revokedDevices.add(deviceId)
      deleteDevicePending(deviceId)
      void deps.host
        .getMcpOAuth()
        .then((manager) => manager.cancelSignInsByOwner(String(deviceId)))
        .catch(() => undefined)
    },
    close(): void {
      pendingAuthByKey.clear()
      recentTerminalByKey.clear()
    },
  }
}
