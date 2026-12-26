import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RemoteAuth } from '../server/remote/auth'
import { createRemoteHandlers } from '../server/remote/handlers'
import type { RemoteHandlers } from '../server/remote/server'
import type { RemoteFileRouteOptions } from '../server/remote/serverFiles'
import type { RemoteRpcDispatcher } from '../server/remote/serverRpc'
import type { SseHub } from '../server/remote/sse'
import type { DurableMainHost } from '../server/session/durableMainHost'
import type { NotificationStore } from '../server/session/notificationStore'
import type { SessionIndexStore } from '../server/session/sessionIndex'
import type { PermissionStore } from '../server/services/permissionStore'
import type { ReviewSeenBucketSnapshot, ReviewSeenStore } from '../server/services/reviewSeenStore'
import { isRemoteWorkspaceKey } from '../src/lib/workspaceLocation'
import { serveAuthorizedArtifactRequest } from './artifactServe'
import { serveAuthorizedAttachmentRequest } from './attachmentServe'
import type { ConversationAttachmentStore } from './attachmentStore'
import { createSessionExportHandler } from './fileExport'
import { serveAuthorizedFileRequest } from './fileServe'
import type { FileSessionStore } from './fileSession'
import type { ArtifactStore } from '../server/services/artifactStore'
import type { HeadlessCipherSource } from './keyFile'
import { buildDaemonRpcDispatcher } from './rpc'
import { resolveAuthorizedCwdOrNull } from './rpc/authorizedCwd'
import {
  isRegisteredDaemonConversation,
  isRegisteredDurableSession,
} from './rpc/registeredConversation'
import type { RpcMethodSpec } from './rpc/types'
import type { DaemonUiEventController } from './runtimeUiEvents'
import type { DaemonUploadStore } from './uploadStore'

export interface DaemonRemoteWiringDeps {
  agentDir: string
  dataDir: string
  version: string
  cipherSource: HeadlessCipherSource
  sessionIndex: SessionIndexStore
  permissionStore: PermissionStore
  notificationStore: NotificationStore
  host: DurableMainHost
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
): Promise<boolean> {
  return isRegisteredDurableSession(sessionIndex, conversationId, { requireActive: true })
}

export async function isAuthorizedLocalAttachmentSession(
  sessionIndex: SessionIndexStore,
  conversationId: number
): Promise<boolean> {
  return (
    (await isAuthorizedWritableSession(sessionIndex, conversationId)) &&
    !isRemoteWorkspaceKey(sessionIndex.getDurableWorkspacePath(`durable://${conversationId}`))
  )
}

export function buildDaemonRemoteHandlers(deps: DaemonRemoteWiringDeps): RemoteHandlers {
  return createRemoteHandlers({
    getHealth: () => ({
      ok: true,
      pid: process.pid,
      version: deps.version,
      cipherSource: deps.cipherSource,
    }),
    isControlEnabled: deps.isControlEnabled,
    isBrowserAvailable: () => false,
    multiSession: true,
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
      isRegisteredDaemonConversation(deps.sessionIndex, deps.host, conversationId),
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
  attachments: ConversationAttachmentStore
  artifactStore?: ArtifactStore
  servePreview?: (token: string, deviceId: number, response: ServerResponse) => void
}): Omit<RemoteFileRouteOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'> {
  const { artifactStore } = options
  return {
    fileSessions: options.fileSessions,
    servePreview: options.servePreview,
    serveAttachment: (conversationIdParam, idParam, request, response) =>
      serveAuthorizedAttachmentRequest(
        {
          attachmentStore: options.attachments,
          isAuthorizedConversation: (id) =>
            isAuthorizedLocalAttachmentSession(options.sessionIndex, id),
        },
        conversationIdParam,
        idParam,
        request,
        response
      ),
    serveArtifact: artifactStore
      ? (id, response) =>
          serveAuthorizedArtifactRequest(
            {
              artifactStore,
              isAuthorizedConversation: (convId) =>
                isAuthorizedWritableSession(options.sessionIndex, convId),
            },
            id,
            response
          )
      : undefined,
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

export function subscribeDeviceLifecycle(deps: {
  readonly auth: RemoteAuth
  readonly hub: SseHub
  readonly fileSessions: FileSessionStore
  readonly isControlEnabled: () => boolean
  readonly dropInteractiveForDevice: (deviceId: number, permanent: boolean) => void
  readonly dropOperatorOAuth: (deviceId: number) => void
  readonly onDeviceRevoked?: (deviceId: number) => void
}): () => void {
  const unsubRevoke = deps.auth.onRevoke((deviceId) => {
    deps.hub.dropDevice(deviceId)
    deps.fileSessions.dropDevice(deviceId)
    deps.dropInteractiveForDevice(deviceId, true)
    deps.onDeviceRevoked?.(deviceId)
  })
  const unsubRole = deps.auth.onRoleChange((deviceId, role) => {
    if (role === 'viewer') {
      deps.hub.dropDevice(deviceId)
      deps.fileSessions.dropDevice(deviceId)
      deps.dropInteractiveForDevice(deviceId, false)
      return
    }
    if (role === 'operator') {
      deps.hub.purgeDeviceEvents(deviceId)
      deps.dropOperatorOAuth(deviceId)
    }
    deps.hub.sendToDevice(deviceId, 'control_update', {
      controlEnabled: deps.isControlEnabled(),
      hasActiveSession: false,
      deviceRole: role,
    })
  })
  return () => {
    unsubRevoke()
    unsubRole()
  }
}
