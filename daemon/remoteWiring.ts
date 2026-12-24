import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RemoteAuth } from '../server/remote/auth'
import type { GateRegistry } from '../server/remote/gates'
import { createRemoteHandlers } from '../server/remote/handlers'
import type { RemoteHandlers } from '../server/remote/server'
import type { RemoteFileRouteOptions } from '../server/remote/serverFiles'
import type { RemoteRpcDispatcher } from '../server/remote/serverRpc'
import { BackgroundOpError } from '../server/session/durableBackgroundOps'
import type { DurableMainHost } from '../server/session/durableMainHost'
import type { NotificationStore } from '../server/session/notificationStore'
import type { SessionIndexStore } from '../server/session/sessionIndex'
import type { PermissionStore } from '../server/services/permissionStore'
import type { ReviewSeenBucketSnapshot, ReviewSeenStore } from '../server/services/reviewSeenStore'
import { isRemoteWorkspaceKey } from '../src/lib/workspaceLocation'
import { createSessionExportHandler } from './fileExport'
import { serveAuthorizedFileRequest } from './fileServe'
import type { FileSessionStore } from './fileSession'
import type { HeadlessCipherSource } from './keyFile'
import { buildDaemonRpcDispatcher } from './rpc'
import { resolveAuthorizedCwdOrNull } from './rpc/authorizedCwd'
import type { RpcMethodSpec } from './rpc/types'
import type { DaemonUiEventController } from './runtimeUiEvents'
import type { DaemonUploadStore } from './uploadStore'
import { validateLocalWorkspacePath } from './workspaceGuard'

export interface DaemonRemoteWiringDeps {
  agentDir: string
  dataDir: string
  version: string
  cipherSource: HeadlessCipherSource
  sessionIndex: SessionIndexStore
  permissionStore: PermissionStore
  notificationStore: NotificationStore
  host: DurableMainHost
  registry: GateRegistry
  uiEvents: DaemonUiEventController
  isControlEnabled: () => boolean
  onSessionIndexChanged: () => void
  onNotificationsChanged: () => Promise<void>
  onConversationDeleted?: (conversationId: number) => void
  onPermissionsChanged: () => void
  onFileTreeChanged?: (cwd: string) => void
  onGitStatusChanged?: (cwd: string, status: unknown) => void
  uploads?: DaemonUploadStore
  db?: SqliteDatabase
  auth?: RemoteAuth
  reviewSeenStore?: ReviewSeenStore
  onReviewSeenChanged?: (snapshot: ReviewSeenBucketSnapshot) => void
  extraRpcMethods?: ReadonlyArray<[string, RpcMethodSpec]>
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}

export function isAuthorizedWritableSession(
  sessionIndex: SessionIndexStore,
  conversationId: number
): boolean {
  const sessionPath = `durable://${conversationId}`
  return (
    sessionIndex.isAuthorizedDurableSession(sessionPath) &&
    !sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
  )
}

export function isAuthorizedLocalAttachmentSession(
  sessionIndex: SessionIndexStore,
  conversationId: number
): boolean {
  return (
    isAuthorizedWritableSession(sessionIndex, conversationId) &&
    !isRemoteWorkspaceKey(sessionIndex.getDurableWorkspacePath(`durable://${conversationId}`))
  )
}

export function buildDaemonRemoteHandlers(deps: DaemonRemoteWiringDeps): RemoteHandlers {
  const { sessionIndex, host } = deps
  return createRemoteHandlers({
    auth: {
      getAgentDir: () => deps.agentDir,
      getSessionState: () => null,
      getSessionIndex: () => sessionIndex,
      activeWorkspacePath: () => null,
    },
    sessionIndex: () => sessionIndex,
    getDurableTrajectory: (conversationId) => host.getSessionTrajectory(conversationId),
    registry: deps.registry,
    getHealth: () => ({
      ok: true,
      pid: process.pid,
      version: deps.version,
      cipherSource: deps.cipherSource,
    }),
    isBrowserAvailable: () => false,
    multiSession: true,
    conversationControl: {
      isControlEnabled: deps.isControlEnabled,
      isAuthorized: (conversationId) => isAuthorizedWritableSession(sessionIndex, conversationId),
      submit: (conversationId, mode, text, requestId) =>
        host.submitConversationInput(conversationId, mode, text, requestId),
      abort: (conversationId) => host.abortConversation(conversationId),
      onAudit: (line) => deps.log('info', line),
    },
    daemonApi: {
      isControlEnabled: deps.isControlEnabled,
      listWorkspaces: () => sessionIndex.listWorkspaces(),
      listModels: () => host.providers.getModels(),
      listProviders: () => host.providers.getProviders(),
      createConversation: async (input) => {
        let canonical: string
        if (isRemoteWorkspaceKey(input.cwd)) {
          canonical = input.cwd
        } else {
          try {
            canonical = validateLocalWorkspacePath(input.cwd, deps.dataDir)
          } catch {
            throw new BackgroundOpError(403, 'workspace_not_allowed', 'Workspace is not allowed')
          }
        }
        const registered = await sessionIndex.listWorkspaces()
        if (!registered.some((ws) => ws.path === canonical)) {
          throw new BackgroundOpError(403, 'workspace_not_allowed', 'Workspace is not registered')
        }
        return host.createBackgroundConversation({
          cwd: canonical,
          model: input.model,
          thinkingLevel: input.thinkingLevel,
        })
      },
      setConversationModel: (input) => host.setBackgroundConversationModel(input),
      onAudit: (line) => deps.log('info', line),
    },
  })
}

export function buildDaemonRpc(deps: DaemonRemoteWiringDeps): RemoteRpcDispatcher {
  const auth = deps.auth
  return buildDaemonRpcDispatcher({
    agentDir: deps.agentDir,
    dataDir: deps.dataDir,
    version: deps.version,
    sessionIndex: deps.sessionIndex,
    permissionStore: deps.permissionStore,
    notificationStore: deps.notificationStore,
    host: deps.host,
    uiEvents: deps.uiEvents,
    isControlEnabled: deps.isControlEnabled,
    onSessionIndexChanged: deps.onSessionIndexChanged,
    onNotificationsChanged: deps.onNotificationsChanged,
    onConversationDeleted: deps.onConversationDeleted,
    onPermissionsChanged: deps.onPermissionsChanged,
    onFileTreeChanged: deps.onFileTreeChanged,
    onGitStatusChanged: deps.onGitStatusChanged,
    uploads: deps.uploads,
    db: deps.db,
    resolveDeviceRole: auth ? (deviceId) => auth.getDeviceRole(deviceId) : undefined,
    reviewSeenStore: deps.reviewSeenStore,
    onReviewSeenChanged: deps.onReviewSeenChanged,
    extraMethods: deps.extraRpcMethods,
    isConversationAuthorized: (conversationId) =>
      deps.host.isConversationAuthorized(conversationId),
    onAudit: (line) => deps.log('info', line),
  })
}

export function buildDaemonFileRoutes(options: {
  fileSessions: FileSessionStore
  auth: RemoteAuth
  agentDir: string
  dataDir: string
  sessionIndex: SessionIndexStore
  host: DurableMainHost
  getDb: () => SqliteDatabase | undefined
  servePreview?: (token: string, deviceId: number, response: ServerResponse) => void
  serveAttachment?: (
    conversationIdParam: string,
    idParam: string,
    request: IncomingMessage,
    response: ServerResponse
  ) => Promise<void>
  serveArtifact?: (id: string, response: ServerResponse) => Promise<void>
}): Omit<RemoteFileRouteOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'> {
  return {
    fileSessions: options.fileSessions,
    servePreview: options.servePreview,
    serveAttachment: options.serveAttachment,
    serveArtifact: options.serveArtifact,
    serveExport: createSessionExportHandler({
      agentDir: options.agentDir,
      isAuthorizedWritableSession: (conversationId) =>
        isAuthorizedWritableSession(options.sessionIndex, conversationId),
      exportConversation: (conversationId, targetPath) =>
        options.host.exportConversation(conversationId, targetPath),
    }),
    isDeviceActive: (deviceId: number) => options.auth.isDeviceActive(deviceId),
    serveFile: (request: IncomingMessage, response: ServerResponse) =>
      serveAuthorizedFileRequest(
        {
          resolveAuthorizedCwd: (rawCwd) =>
            resolveAuthorizedCwdOrNull(
              { dataDir: options.dataDir, sessionIndex: options.sessionIndex, db: options.getDb() },
              rawCwd
            ),
        },
        request,
        response
      ),
  }
}
