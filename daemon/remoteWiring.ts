import type { GateRegistry } from '../electron/remote/gates'
import { createRemoteHandlers } from '../electron/remote/handlers'
import type { RemoteHandlers } from '../electron/remote/server'
import type { RemoteRpcDispatcher } from '../electron/remote/serverRpc'
import { BackgroundOpError } from '../electron/session/durableBackgroundOps'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { NotificationStore } from '../electron/session/notificationStore'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import type { PermissionStore } from '../electron/services/permissionStore'
import type { HeadlessCipherSource } from './keyFile'
import { buildDaemonRpcDispatcher } from './rpc'
import type { DaemonUiEventController } from './runtimeUiEvents'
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
  onPermissionsChanged: () => void
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}

function isAuthorizedWritableSession(
  sessionIndex: SessionIndexStore,
  conversationId: number
): boolean {
  const sessionPath = `durable://${conversationId}`
  return (
    sessionIndex.isAuthorizedDurableSession(sessionPath) &&
    !sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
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
        try {
          canonical = validateLocalWorkspacePath(input.cwd, deps.dataDir)
        } catch {
          throw new BackgroundOpError(403, 'workspace_not_allowed', 'Workspace is not allowed')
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
    onPermissionsChanged: deps.onPermissionsChanged,
    onAudit: (line) => deps.log('info', line),
  })
}
