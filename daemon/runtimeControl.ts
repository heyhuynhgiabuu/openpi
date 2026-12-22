import type { RemoteAuth } from '../electron/remote/auth'
import type { RemoteDeviceStore } from '../electron/remote/devices'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import { formatUrlHost, type DaemonBindSpec } from './bind'
import type {
  ControlDeviceItem,
  ControlRequest,
  ControlResponse,
  ControlStatusResult,
  ControlWorkspaceItem,
} from './controlProtocol'
import {
  resolveControlSocketPath,
  startControlSocket,
  type RunningControlSocket,
} from './controlSocket'
import type { HeadlessCipherSource } from './keyFile'
import { collectDaemonMetrics } from './daemonMetrics'
import { validateLocalWorkspacePath } from './workspaceGuard'

export interface DaemonControlDeps {
  readonly getState: () => 'starting' | 'running' | 'stopping'
  readonly version: string
  readonly startedAt: string
  readonly dataDir: string
  readonly endpoint: string
  readonly host?: string
  readonly port: number
  readonly socketPath?: string
  readonly controlSocketPath: string
  readonly ui: 'renderer' | 'pwa' | 'none'
  readonly isControlEnabled: () => boolean
  readonly allowedOrigins: readonly string[]
  readonly cipherSource: HeadlessCipherSource
  readonly auth: RemoteAuth
  readonly deviceStore: RemoteDeviceStore
  readonly sessionIndex: SessionIndexStore
  readonly onSessionIndexChanged: () => void
  readonly getLiveCounts?: () => { readonly sseClients: number; readonly ptySessions: number }
}

function toControlDevice(row: {
  id: number
  name: string
  createdAt: string
  lastSeenAt: string | null
  revokedAt: string | null
}): ControlDeviceItem {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
  }
}

export function buildDaemonControlHandler(
  deps: DaemonControlDeps
): (request: ControlRequest) => Promise<ControlResponse> {
  return async (request: ControlRequest): Promise<ControlResponse> => {
    switch (request.op) {
      case 'status': {
        const [workspaces, devices, metrics] = await Promise.all([
          deps.sessionIndex.listWorkspaces(),
          deps.deviceStore.list(),
          collectDaemonMetrics({
            dataDir: deps.dataDir,
            getSseClients: () => deps.getLiveCounts?.().sseClients ?? 0,
            getPtySessions: () => deps.getLiveCounts?.().ptySessions ?? 0,
          }),
        ])
        const activeDeviceCount = devices.filter((d) => d.revokedAt === null).length
        const hostPart = deps.host !== undefined ? { host: deps.host } : {}
        const sockPart = deps.socketPath !== undefined ? { socketPath: deps.socketPath } : {}
        const result: ControlStatusResult = {
          state: deps.getState(),
          pid: process.pid,
          version: deps.version,
          startedAt: deps.startedAt,
          dataDir: deps.dataDir,
          endpoint: deps.endpoint,
          port: deps.port,
          controlSocketPath: deps.controlSocketPath,
          ui: deps.ui,
          controlEnabled: deps.isControlEnabled(),
          allowedOrigins: [...deps.allowedOrigins],
          cipherSource: deps.cipherSource,
          workspaceCount: workspaces.length,
          activeDeviceCount,
          metrics,
        }
        Object.assign(result, hostPart, sockPart)
        return { ok: true, result }
      }
      case 'pair': {
        const pairing = deps.auth.beginPairing()
        return {
          ok: true,
          result: {
            code: pairing.code,
            expiresAt: pairing.expiresAt,
            endpoint: deps.endpoint,
            allowedOrigins: [...deps.allowedOrigins],
          },
        }
      }
      case 'stop':
        return { ok: true, result: { stopping: true } }
      case 'devices.list': {
        const rows = await deps.deviceStore.list()
        return { ok: true, result: rows.map(toControlDevice) }
      }
      case 'devices.revoke': {
        const revoked = await deps.auth.revokeDevice(request.deviceId)
        if (!revoked) {
          return {
            ok: false,
            error: `Device ${request.deviceId} not found or already revoked`,
            code: 'not_found',
          }
        }
        return { ok: true, result: { revoked: true, deviceId: request.deviceId } }
      }
      case 'workspace.list': {
        const workspaces = await deps.sessionIndex.listWorkspaces()
        const items: ControlWorkspaceItem[] = workspaces.map((ws) => ({
          path: ws.path,
          displayName: ws.displayName,
          sessionCount: ws.sessionCount,
          lastOpenedAt: ws.lastOpenedAt,
        }))
        return { ok: true, result: items }
      }
      case 'workspace.add': {
        const canonical = validateLocalWorkspacePath(request.path, deps.dataDir)
        const stored = await deps.sessionIndex.upsertWorkspace(canonical)
        deps.onSessionIndexChanged()
        return { ok: true, result: { path: stored } }
      }
      default: {
        const exhaustive: never = request
        return { ok: false, error: `Unsupported op: ${String(exhaustive)}`, code: 'bad_request' }
      }
    }
  }
}

export interface StartDaemonControlOptions {
  readonly enabled: boolean
  readonly env: NodeJS.ProcessEnv
  readonly platform: NodeJS.Platform
  readonly bind: DaemonBindSpec
  readonly port: number
  readonly uiMode: 'renderer' | 'pwa' | 'none'
  readonly deps: Omit<
    DaemonControlDeps,
    'endpoint' | 'host' | 'port' | 'socketPath' | 'controlSocketPath' | 'ui'
  >
  readonly onExternalStop?: () => void
  readonly log: (level: 'info' | 'warn' | 'error', text: string) => void
}

export async function startDaemonControlIfSupported(
  options: StartDaemonControlOptions
): Promise<RunningControlSocket | null> {
  if (!options.enabled) return null
  const controlSocketPath = resolveControlSocketPath(options.deps.dataDir, {
    env: options.env,
    platform: options.platform,
    createDir: true,
  })
  if (!controlSocketPath) return null
  const endpoint =
    options.bind.kind === 'unix'
      ? `unix://${options.bind.socketPath}`
      : `http://${formatUrlHost(options.bind.host)}:${options.port}`
  const handlerDeps: DaemonControlDeps =
    options.bind.kind === 'tcp'
      ? {
          ...options.deps,
          endpoint,
          host: options.bind.host,
          port: options.port,
          controlSocketPath,
          ui: options.uiMode,
        }
      : {
          ...options.deps,
          endpoint,
          port: options.port,
          socketPath: options.bind.socketPath,
          controlSocketPath,
          ui: options.uiMode,
        }
  return startControlSocket({
    socketPath: controlSocketPath,
    handleRequest: buildDaemonControlHandler(handlerDeps),
    onStop: () => {
      options.onExternalStop?.()
    },
  })
}
