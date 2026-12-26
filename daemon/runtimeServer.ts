import type { ServerResponse } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RemoteAuth } from '../server/remote/auth'
import type { RemoteDeviceStore } from '../server/remote/devices'
import type { RunningRemoteServer } from '../server/remote/server'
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
import type { ConversationAttachmentStore } from './attachmentStore'
import type { SessionSearchIndex } from '../server/session/sessionSearchIndex'
import type { DaemonBindSpec } from './bind'
import { createCfAccessVerifier, type CfAccessConfig } from './cfAccess'
import { createDevPreviewLifecycle } from './devPreviewListener'
import type { FileSessionStore } from './fileSession'
import type { HostConfig } from './hostConfig'
import type { HeadlessCipherSource } from './keyFile'
import { startPrimaryAndLocalServers, validateLocalListeners } from './localListeners'
import { createDaemonPreviewStore } from './previewStore'
import {
  buildDaemonFileRoutes,
  buildDaemonRemoteHandlers,
  buildDaemonRpc,
  isAuthorizedLocalAttachmentSession,
  isAuthorizedWritableSession,
  subscribeDeviceLifecycle,
} from './remoteWiring'
import { buildAttachmentRpcMethods } from './rpc/attachmentMethods'
import { buildArtifactRpcMethods } from './rpc/artifactMethods'
import { buildDeviceRpcMethods } from './rpc/deviceMethods'
import { isRegisteredDaemonConversation } from './rpc/registeredConversation'
import { buildSearchRpcMethods } from './rpc/searchMethods'
import { createDaemonMcpOAuthController } from './rpc/mcpOAuthController'
import { createDaemonProviderOAuthController } from './rpc/providerOAuthController'
import { buildRemoteTargetRpcMethods } from './rpc/remoteTargetMethods'
import { createDaemonSideQuestionController } from './rpc/sideQuestionMethods'
import type { RpcMethodSpec } from './rpc/types'
import { createInteractiveDaemonHandles, type InteractiveDaemonHandles } from './runtimeInteractive'
import type { DaemonMcpOAuthHooks, DaemonProviderOAuthHooks } from './runtimeStores'
import type { DaemonUiEventController } from './runtimeUiEvents'
import type { DevPreviewConfig } from './runtimeTypes'
import { buildWebUiManifest, serveWebUiRequest } from './webUi'

export interface StartDaemonHttpOptions {
  readonly hostConfig: HostConfig
  readonly platform?: NodeJS.Platform
  readonly bind: DaemonBindSpec
  readonly localPort?: number
  readonly localSocketPath?: string
  readonly preview?: DevPreviewConfig
  readonly controlSocketPath?: string | null
  readonly ptySocketPath?: string | null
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
  readonly extraRpcMethods?: ReadonlyArray<[string, RpcMethodSpec]>
  readonly webUiDir?: string
  readonly log: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface StartedDaemonHttp {
  readonly server: RunningRemoteServer
  readonly localPort?: number
  readonly localSocketPath?: string
  readonly previewPort?: number
  readonly interactive: InteractiveDaemonHandles
  readonly unsubRevoke: () => void
}

export async function startDaemonHttpServer(
  options: StartDaemonHttpOptions
): Promise<StartedDaemonHttp> {
  const resolvedLocal = validateLocalListeners({
    localPort: options.localPort,
    localSocketPath: options.localSocketPath,
    primaryBind: options.bind,
    controlSocketPath: options.controlSocketPath,
    ptySocketPath: options.ptySocketPath,
    platform: options.platform,
  })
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
  const devPreview = createDevPreviewLifecycle({
    db: options.db,
    dataDir: options.hostConfig.dataDir,
    sessionIndex: options.sessionIndex,
    getDb: options.getDb,
    preview: options.preview,
  })
  const cfAccess = options.cfAccess ? createCfAccessVerifier(options.cfAccess) : undefined
  const isAuthorizedActiveConv = (id: number) =>
    isAuthorizedWritableSession(options.sessionIndex, id)
  const attachmentMethods = buildAttachmentRpcMethods({
    attachmentStore: interactive.attachments,
    isAuthorizedConversation: (id) => isAuthorizedLocalAttachmentSession(options.sessionIndex, id),
  })
  const deviceMethods = buildDeviceRpcMethods(options)
  const searchMethods = options.sessionSearchIndex
    ? buildSearchRpcMethods({
        searchIndex: options.sessionSearchIndex,
        isAuthorizedConversation: isAuthorizedActiveConv,
      })
    : []
  const artifactMethods = options.artifactStore
    ? buildArtifactRpcMethods({
        artifactStore: options.artifactStore,
        isAuthorizedConversation: isAuthorizedActiveConv,
      })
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
    for (const h of [sideQuestion, providerOAuth, previewStore, interactive]) h.dropDevice(deviceId)
    if (permanent) mcpOAuth.dropDevice(deviceId)
    else mcpOAuth.cancelDevice(deviceId)
  }
  const wrappedInteractive: InteractiveDaemonHandles = {
    ...interactive,
    dropDevice: (deviceId) => dropInteractiveForDevice(deviceId, true),
    closeAll: () => {
      options.bindProviderOAuth?.(null)
      options.bindMcpOAuth?.(null)
      for (const ctrl of [sideQuestion, providerOAuth, mcpOAuth]) ctrl.close()
      previewStore.clear()
      interactive.closeAll()
    },
  }
  const unsubRevoke = subscribeDeviceLifecycle({
    auth: options.auth,
    hub: options.hub,
    fileSessions: options.fileSessions,
    isControlEnabled: options.isControlEnabled,
    dropInteractiveForDevice,
    dropOperatorOAuth: (deviceId) => {
      providerOAuth.dropDevice(deviceId)
      mcpOAuth.cancelDevice(deviceId)
    },
    onDeviceRevoked: options.onDeviceRevoked,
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
        ...interactive.rpcMethods,
        ...sideQuestion.methods,
        ...providerOAuth.methods,
        ...mcpOAuth.methods,
        ...previewStore.methods,
        ...devPreview.methods,
        ...deviceMethods,
        ...attachmentMethods,
        ...searchMethods,
        ...artifactMethods,
        ...remoteTargetMethods,
        ...(options.extraRpcMethods ?? []),
      ],
      log: options.log,
    }
    const webUiManifest = options.webUiDir ? buildWebUiManifest(options.webUiDir) : null
    const fileRoutes = buildDaemonFileRoutes({
      fileSessions: options.fileSessions,
      auth: options.auth,
      agentDir: options.hostConfig.agentDir,
      dataDir: options.hostConfig.dataDir,
      sessionIndex: options.sessionIndex,
      host: options.host,
      getDb: options.getDb,
      attachments: interactive.attachments,
      artifactStore: options.artifactStore,
      servePreview: (tok, devId, res) => previewStore.servePreview(tok, devId, res),
    })
    const started = await startPrimaryAndLocalServers(
      {
        auth: options.auth,
        handlers: buildDaemonRemoteHandlers(wiringDeps),
        authorizeConversationEvents: (id: number) =>
          isRegisteredDaemonConversation(options.sessionIndex, options.host, id),
        hub: options.hub,
        serveWebUi: webUiManifest
          ? (req, pathname, res) => serveWebUiRequest(webUiManifest, pathname, res, req)
          : undefined,
        rpc: buildDaemonRpc(wiringDeps),
        fileRoutes,
        ticketRoutes: interactive.ticketRoutes,
        upgrade: interactive.handleUpgrade,
      },
      {
        bind: options.bind,
        trustProxy: options.trustProxy,
        allowedOrigins: options.allowedOrigins,
        cfAccess,
      },
      resolvedLocal
    )
    const withPreview = await devPreview.attachToServer(started, options.bind.kind === 'tcp')
    return {
      server: withPreview.server,
      localPort: started.localPort,
      localSocketPath: started.localSocketPath,
      previewPort: withPreview.previewPort,
      interactive: wrappedInteractive,
      unsubRevoke,
    }
  } catch (error) {
    unsubRevoke()
    wrappedInteractive.closeAll()
    throw error
  }
}
