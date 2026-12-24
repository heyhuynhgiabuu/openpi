import type { ServerResponse } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RemoteAuth } from '../server/remote/auth'
import type { RemoteDeviceStore } from '../server/remote/devices'
import type { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import type { SseHub } from '../server/remote/sse'
import { clearAgentReviewChanges } from '../server/services/agentReview'
import type { ArtifactStore } from '../server/services/artifactStore'
import type { PermissionStore } from '../server/services/permissionStore'
import type { ReviewSeenStore } from '../server/services/reviewSeenStore'
import { durableSessionPath } from '../server/session/durablePath'
import type { DurableMainHost } from '../server/session/durableMainHost'
import type { NotificationStore } from '../server/session/notificationStore'
import type { RemoteTargetStore } from '../server/session/remoteTargetStore'
import type { SessionIndexStore } from '../server/session/sessionIndex'
import { isRemoteWorkspaceKey } from '../src/lib/workspaceLocation'
import { serveAuthorizedAttachmentRequest } from './attachmentServe'
import type { ConversationAttachmentStore } from './attachmentStore'
import type { SessionSearchIndex } from '../server/session/sessionSearchIndex'
import { serveAuthorizedArtifactRequest } from './artifactServe'
import type { DaemonBindSpec } from './bind'
import { createCfAccessVerifier, type CfAccessConfig } from './cfAccess'
import type { FileSessionStore } from './fileSession'
import type { HostConfig } from './hostConfig'
import type { HeadlessCipherSource } from './keyFile'
import { createDaemonPreviewStore } from './previewStore'
import {
  buildDaemonFileRoutes,
  buildDaemonRemoteHandlers,
  buildDaemonRpc,
  isAuthorizedLocalAttachmentSession,
  isAuthorizedWritableSession,
} from './remoteWiring'
import { buildAttachmentRpcMethods } from './rpc/attachmentMethods'
import { buildArtifactRpcMethods } from './rpc/artifactMethods'
import { buildDeviceRpcMethods } from './rpc/deviceMethods'
import { buildSearchRpcMethods } from './rpc/searchMethods'
import { createDaemonMcpOAuthController } from './rpc/mcpOAuthController'
import { createDaemonProviderOAuthController } from './rpc/providerOAuthController'
import { buildRemoteTargetRpcMethods } from './rpc/remoteTargetMethods'
import { createDaemonSideQuestionController } from './rpc/sideQuestionMethods'
import { createInteractiveDaemonHandles, type InteractiveDaemonHandles } from './runtimeInteractive'
import type { DaemonMcpOAuthHooks, DaemonProviderOAuthHooks } from './runtimeStores'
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
  readonly reviewSeenStore?: ReviewSeenStore
  readonly attachmentStore?: ConversationAttachmentStore
  readonly sessionSearchIndex?: SessionSearchIndex
  readonly artifactStore?: ArtifactStore
  readonly notificationStore: NotificationStore
  readonly remoteTargetStore: RemoteTargetStore
  readonly host: DurableMainHost
  readonly auth: RemoteAuth
  readonly deviceStore: RemoteDeviceStore
  readonly localAttachDeviceId?: number
  readonly cfAccess?: CfAccessConfig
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
  readonly bindProviderOAuth?: (hooks: DaemonProviderOAuthHooks | null) => void
  readonly bindMcpOAuth?: (hooks: DaemonMcpOAuthHooks | null) => void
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
    attachmentStore: options.attachmentStore,
    getDb: options.getDb,
    isControlEnabled: options.isControlEnabled,
    trustProxy: options.trustProxy,
    allowedOrigins: options.allowedOrigins,
    socketPath: options.bind.kind === 'unix' ? options.bind.socketPath : undefined,
  })
  const sideQuestion = createDaemonSideQuestionController({
    dataDir: options.hostConfig.dataDir,
    agentDir: options.hostConfig.agentDir,
    sessionIndex: options.sessionIndex,
    host: options.host,
    hub: options.hub,
    getDb: options.getDb,
  })
  const providerOAuth = createDaemonProviderOAuthController({
    host: options.host,
    hub: options.hub,
  })
  const mcpOAuth = createDaemonMcpOAuthController({
    agentDir: options.hostConfig.agentDir,
    dataDir: options.hostConfig.dataDir,
    sessionIndex: options.sessionIndex,
    host: options.host,
    hub: options.hub,
    onAudit: (line) => options.log('info', line),
  })
  const previewStore = createDaemonPreviewStore()
  const cfAccess = options.cfAccess ? createCfAccessVerifier(options.cfAccess) : undefined
  const isAuthorizedActiveConv = (id: number) =>
    isAuthorizedWritableSession(options.sessionIndex, id)
  const isAuthorizedLocalAttachmentConv = (id: number) =>
    isAuthorizedLocalAttachmentSession(options.sessionIndex, id)
  const attachmentMethods = buildAttachmentRpcMethods({
    attachmentStore: interactive.attachments,
    isAuthorizedConversation: isAuthorizedLocalAttachmentConv,
  })
  const deviceMethods = buildDeviceRpcMethods({
    auth: options.auth,
    deviceStore: options.deviceStore,
    localAttachDeviceId: options.localAttachDeviceId,
  })
  const searchMethods = options.sessionSearchIndex
    ? buildSearchRpcMethods({
        searchIndex: options.sessionSearchIndex,
        isAuthorizedConversation: isAuthorizedActiveConv,
      })
    : []
  const artifactStore = options.artifactStore
  const artifactMethods = artifactStore
    ? buildArtifactRpcMethods({ artifactStore, isAuthorizedConversation: isAuthorizedActiveConv })
    : []
  const remoteTargetMethods = buildRemoteTargetRpcMethods({
    remoteTargetStore: options.remoteTargetStore,
    host: options.host,
    onSessionIndexChanged: options.onSessionIndexChanged,
    onAudit: (line) => options.log('info', line),
  })
  options.bindProviderOAuth?.(providerOAuth)
  options.bindMcpOAuth?.(mcpOAuth)
  const dropInteractiveForDevice = (deviceId: number, permanent: boolean): void => {
    sideQuestion.dropDevice(deviceId)
    providerOAuth.dropDevice(deviceId)
    if (permanent) mcpOAuth.dropDevice(deviceId)
    else mcpOAuth.cancelDevice(deviceId)
    previewStore.dropDevice(deviceId)
    interactive.dropDevice(deviceId)
  }
  const wrappedInteractive: InteractiveDaemonHandles = {
    ...interactive,
    dropDevice: (deviceId) => dropInteractiveForDevice(deviceId, true),
    closeAll: () => {
      options.bindProviderOAuth?.(null)
      options.bindMcpOAuth?.(null)
      sideQuestion.close()
      providerOAuth.close()
      mcpOAuth.close()
      previewStore.clear()
      interactive.closeAll()
    },
  }
  const unsubRevokeRaw = options.auth.onRevoke((deviceId) => {
    options.hub.dropDevice(deviceId)
    options.fileSessions.dropDevice(deviceId)
    dropInteractiveForDevice(deviceId, true)
    options.onDeviceRevoked?.(deviceId)
  })
  const unsubRole = options.auth.onRoleChange((deviceId, role) => {
    if (role === 'viewer') {
      options.hub.dropDevice(deviceId)
      options.fileSessions.dropDevice(deviceId)
      dropInteractiveForDevice(deviceId, false)
    } else if (role === 'operator') {
      options.hub.purgeDeviceEvents(deviceId)
      providerOAuth.dropDevice(deviceId)
      mcpOAuth.cancelDevice(deviceId)
    }
  })
  const unsubRevoke = () => {
    unsubRevokeRaw()
    unsubRole()
  }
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
      onConversationDeleted: (conversationId: number) => {
        interactive.attachments.removeConversationDir(conversationId)
        clearAgentReviewChanges(undefined, durableSessionPath(conversationId))
      },
      onPermissionsChanged: options.onPermissionsChanged,
      onFileTreeChanged: (cwd: string) => options.hub.broadcastFileTreeChanged(cwd),
      onGitStatusChanged: (cwd: string, status: unknown) =>
        options.hub.broadcastGitStatusChanged(cwd, status),
      uploads: interactive.uploads,
      db: options.db,
      auth: options.auth,
      reviewSeenStore: options.reviewSeenStore,
      onReviewSeenChanged: (snap: unknown) => options.hub.broadcastReviewSeenChanged(snap),
      extraRpcMethods: [
        ...sideQuestion.methods,
        ...providerOAuth.methods,
        ...mcpOAuth.methods,
        ...previewStore.methods,
        ...deviceMethods,
        ...attachmentMethods,
        ...searchMethods,
        ...artifactMethods,
        ...remoteTargetMethods,
      ],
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
      serveWebUi: webUiManifest
        ? (request, pathname: string, response: ServerResponse) =>
            serveWebUiRequest(webUiManifest, pathname, response, request)
        : undefined,
      rpc: buildDaemonRpc(wiringDeps),
      fileRoutes: buildDaemonFileRoutes({
        fileSessions: options.fileSessions,
        auth: options.auth,
        agentDir: options.hostConfig.agentDir,
        dataDir: options.hostConfig.dataDir,
        sessionIndex: options.sessionIndex,
        host: options.host,
        getDb: options.getDb,
        servePreview: (token, deviceId, response) =>
          previewStore.servePreview(token, deviceId, response),
        serveAttachment: (convIdParam, idParam, request, response) =>
          serveAuthorizedAttachmentRequest(
            {
              attachmentStore: interactive.attachments,
              isAuthorizedConversation: isAuthorizedLocalAttachmentConv,
            },
            convIdParam,
            idParam,
            request,
            response
          ),
        serveArtifact: artifactStore
          ? (id, response) =>
              serveAuthorizedArtifactRequest(
                {
                  artifactStore,
                  isAuthorizedConversation: isAuthorizedActiveConv,
                },
                id,
                response
              )
          : undefined,
      }),
      ticketRoutes: interactive.ticketRoutes,
      cfAccess,
      upgrade: interactive.handleUpgrade,
    })
    return { server, interactive: wrappedInteractive, unsubRevoke }
  } catch (error) {
    unsubRevoke()
    wrappedInteractive.closeAll()
    throw error
  }
}
