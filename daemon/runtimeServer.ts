import type { ServerResponse } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RemoteAuth } from '../electron/remote/auth'
import type { GateRegistry } from '../electron/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import type { SseHub } from '../electron/remote/sse'
import type { PermissionStore } from '../electron/services/permissionStore'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { NotificationStore } from '../electron/session/notificationStore'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import type { DaemonBindSpec } from './bind'
import type { FileSessionStore } from './fileSession'
import type { HostConfig } from './hostConfig'
import type { HeadlessCipherSource } from './keyFile'
import { buildDaemonFileRoutes, buildDaemonRemoteHandlers, buildDaemonRpc } from './remoteWiring'
import { createInteractiveDaemonHandles, type InteractiveDaemonHandles } from './runtimeInteractive'
import type { DaemonUiEventController } from './runtimeUiEvents'
import { buildWebUiManifest, serveWebUiRequest } from './webUi'

export interface StartDaemonHttpOptions {
  readonly hostConfig: HostConfig
  readonly bind: DaemonBindSpec
  readonly allowedOrigins: readonly string[]
  readonly trustProxy: boolean
  readonly cipherSource: HeadlessCipherSource
  readonly sessionIndex: SessionIndexStore
  readonly permissionStore: PermissionStore
  readonly notificationStore: NotificationStore
  readonly host: DurableMainHost
  readonly auth: RemoteAuth
  readonly registry: GateRegistry
  readonly uiEvents: DaemonUiEventController
  readonly hub: SseHub
  readonly fileSessions: FileSessionStore
  readonly isControlEnabled: () => boolean
  readonly onSessionIndexChanged: () => void
  readonly onNotificationsChanged: () => Promise<void>
  readonly onPermissionsChanged: () => void
  readonly getDb: () => SqliteDatabase | undefined
  readonly db: SqliteDatabase
  readonly onDeviceRevoked?: (deviceId: number) => void
  readonly shellDir?: string
  readonly webUiDir?: string
  readonly log: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface StartedDaemonHttp {
  readonly server: RunningRemoteServer
  readonly interactive: InteractiveDaemonHandles
  readonly unsubRevoke: () => void
}

export async function startDaemonHttpServer(
  options: StartDaemonHttpOptions
): Promise<StartedDaemonHttp> {
  const interactive = createInteractiveDaemonHandles({
    dataDir: options.hostConfig.dataDir,
    auth: options.auth,
    sessionIndex: options.sessionIndex,
    getDb: options.getDb,
    isControlEnabled: options.isControlEnabled,
    trustProxy: options.trustProxy,
    allowedOrigins: options.allowedOrigins,
    socketPath: options.bind.kind === 'unix' ? options.bind.socketPath : undefined,
  })
  const unsubRevoke = options.auth.onRevoke((deviceId) => {
    options.hub.dropDevice(deviceId)
    options.fileSessions.dropDevice(deviceId)
    interactive.dropDevice(deviceId)
    options.onDeviceRevoked?.(deviceId)
  })
  try {
    const wiringDeps = {
      agentDir: options.hostConfig.agentDir,
      dataDir: options.hostConfig.dataDir,
      version: options.hostConfig.version,
      cipherSource: options.cipherSource,
      sessionIndex: options.sessionIndex,
      permissionStore: options.permissionStore,
      notificationStore: options.notificationStore,
      host: options.host,
      registry: options.registry,
      uiEvents: options.uiEvents,
      isControlEnabled: options.isControlEnabled,
      onSessionIndexChanged: options.onSessionIndexChanged,
      onNotificationsChanged: options.onNotificationsChanged,
      onPermissionsChanged: options.onPermissionsChanged,
      onFileTreeChanged: (cwd: string) => options.hub.broadcastFileTreeChanged(cwd),
      onGitStatusChanged: (cwd: string, status: unknown) =>
        options.hub.broadcastGitStatusChanged(cwd, status),
      uploads: interactive.uploads,
      db: options.db,
      log: options.log,
    }
    const webUiManifest = options.webUiDir ? buildWebUiManifest(options.webUiDir) : null
    const server = await startRemoteServer({
      auth: options.auth,
      handlers: buildDaemonRemoteHandlers(wiringDeps),
      port: options.bind.kind === 'tcp' ? options.bind.port : 0,
      host: options.bind.kind === 'tcp' ? options.bind.host : undefined,
      socketPath: options.bind.kind === 'unix' ? options.bind.socketPath : undefined,
      allowedOrigins: options.allowedOrigins,
      trustProxy: options.trustProxy,
      authorizeConversationEvents: (conversationId: number) =>
        options.host.isConversationAuthorized(conversationId),
      hub: options.hub,
      shellDir: options.shellDir,
      serveWebUi: webUiManifest
        ? (request, pathname: string, response: ServerResponse) =>
            serveWebUiRequest(webUiManifest, pathname, response, request)
        : undefined,
      rpc: buildDaemonRpc(wiringDeps),
      fileRoutes: buildDaemonFileRoutes({
        fileSessions: options.fileSessions,
        auth: options.auth,
        dataDir: options.hostConfig.dataDir,
        sessionIndex: options.sessionIndex,
        getDb: options.getDb,
      }),
      ticketRoutes: interactive.ticketRoutes,
      upgrade: interactive.handleUpgrade,
    })
    return { server, interactive, unsubRevoke }
  } catch (error) {
    unsubRevoke()
    interactive.closeAll()
    throw error
  }
}
