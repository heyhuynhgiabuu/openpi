import type { RemoteRpcDispatcher } from '../../electron/remote/serverRpc'
import { buildAgentReviewRpcMethods, type AgentReviewRpcDeps } from './agentReviewMethods'
import { buildConfigRpcMethods, type ConfigRpcDeps } from './configMethods'
import { buildConversationRpcMethods, type ConversationRpcDeps } from './conversationMethods'
import { createRpcDispatcher } from './dispatcher'
import { buildFileRpcMethods, type FileRpcDeps } from './fileMethods'
import { buildGitRpcMethods, type GitRpcDeps } from './gitMethods'
import { buildProviderAndResourceRpcMethods } from './providerMethods'
import { buildSessionRpcMethods, type SessionRpcDeps } from './sessionMethods'
import type { RpcMethodSpec } from './types'

export interface DaemonRpcDeps
  extends
    SessionRpcDeps,
    ConversationRpcDeps,
    ConfigRpcDeps,
    FileRpcDeps,
    GitRpcDeps,
    AgentReviewRpcDeps {
  readonly onAudit?: (line: string) => void
}

export function buildDaemonRpcDispatcher(deps: DaemonRpcDeps): RemoteRpcDispatcher {
  const entries: Array<[string, RpcMethodSpec]> = [
    ...buildSessionRpcMethods(deps),
    ...buildConversationRpcMethods(deps),
    ...buildConfigRpcMethods(deps),
    ...buildProviderAndResourceRpcMethods(deps),
    ...buildFileRpcMethods(deps),
    ...buildGitRpcMethods(deps),
    ...buildAgentReviewRpcMethods(deps),
  ]
  const methods = new Map<string, RpcMethodSpec>(entries)
  return createRpcDispatcher({
    methods,
    isControlEnabled: deps.isControlEnabled,
    onAudit: deps.onAudit,
  })
}
