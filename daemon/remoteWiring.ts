import type { GateRegistry } from '../electron/remote/gates'
import { createRemoteHandlers } from '../electron/remote/handlers'
import type { RemoteHandlers } from '../electron/remote/server'
import { BackgroundOpError } from '../electron/session/durableBackgroundOps'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import type { HeadlessCipherSource } from './keyFile'
import { validateLocalWorkspacePath } from './workspaceGuard'

export interface DaemonRemoteWiringDeps {
  agentDir: string
  dataDir: string
  version: string
  cipherSource: HeadlessCipherSource
  sessionIndex: SessionIndexStore
  host: DurableMainHost
  registry: GateRegistry
  isControlEnabled: () => boolean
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
