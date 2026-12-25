import type { DeviceRole } from '../../server/remote/devices'
import type { RemoteRpcDispatcher } from '../../server/remote/serverRpc'
import { buildAgentReviewRpcMethods, type AgentReviewRpcDeps } from './agentReviewMethods'
import { buildConfigRpcMethods, type ConfigRpcDeps } from './configMethods'
import { buildConversationRpcMethods, type ConversationRpcDeps } from './conversationMethods'
import { createRpcDispatcher } from './dispatcher'
import { buildFileRpcMethods, type FileRpcDeps } from './fileMethods'
import { buildGitRpcMethods, type GitRpcDeps } from './gitMethods'
import { buildMcpRpcMethods } from './mcpMethods'
import { buildProviderAndResourceRpcMethods } from './providerMethods'
import type {
  ReviewSeenBucketSnapshot,
  ReviewSeenStore,
} from '../../server/services/reviewSeenStore'
import { buildResourceRpcMethods, type ResourceRpcDeps } from './resourceMethods'
import { buildReviewSeenRpcMethods } from './reviewSeenMethods'
import { buildSessionRpcMethods, type SessionRpcDeps } from './sessionMethods'
import type { RpcMethodSpec } from './types'

export interface DaemonRpcDeps
  extends
    SessionRpcDeps,
    ConversationRpcDeps,
    ConfigRpcDeps,
    ResourceRpcDeps,
    FileRpcDeps,
    GitRpcDeps,
    AgentReviewRpcDeps {
  readonly resolveDeviceRole?: (deviceId: number) => Promise<DeviceRole | null>
  readonly reviewSeenStore?: ReviewSeenStore
  readonly onReviewSeenChanged?: (snapshot: ReviewSeenBucketSnapshot) => void
  readonly extraMethods?: ReadonlyArray<[string, RpcMethodSpec]>
  readonly onAudit?: (line: string) => void
}

export function buildDaemonRpcDispatcher(deps: DaemonRpcDeps): RemoteRpcDispatcher {
  const entries: Array<[string, RpcMethodSpec]> = [
    ...buildSessionRpcMethods(deps),
    ...buildConversationRpcMethods(deps),
    ...buildConfigRpcMethods(deps),
    ...buildProviderAndResourceRpcMethods(deps),
    ...buildResourceRpcMethods(deps),
    ...buildMcpRpcMethods(deps),
    ...buildFileRpcMethods(deps),
    ...buildGitRpcMethods(deps),
    ...buildAgentReviewRpcMethods(deps),
    ...(deps.reviewSeenStore
      ? buildReviewSeenRpcMethods({
          dataDir: deps.dataDir,
          sessionIndex: deps.sessionIndex,
          db: deps.db,
          reviewSeenStore: deps.reviewSeenStore,
          onReviewSeenChanged: deps.onReviewSeenChanged,
        })
      : []),
    ...(deps.extraMethods ?? []),
  ]
  const methods = new Map<string, RpcMethodSpec>(entries)
  return createRpcDispatcher({
    methods,
    isControlEnabled: deps.isControlEnabled,
    resolveDeviceRole: deps.resolveDeviceRole,
    onAudit: deps.onAudit,
  })
}
