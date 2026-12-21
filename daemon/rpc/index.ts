import type { RemoteRpcDispatcher } from '../../electron/remote/serverRpc'
import { buildConfigRpcMethods, type ConfigRpcDeps } from './configMethods'
import { buildConversationRpcMethods } from './conversationMethods'
import { createRpcDispatcher } from './dispatcher'
import { buildProviderAndResourceRpcMethods } from './providerMethods'
import { buildSessionRpcMethods, type SessionRpcDeps } from './sessionMethods'
import type { RpcMethodSpec } from './types'

export interface DaemonRpcDeps extends SessionRpcDeps, ConfigRpcDeps {
  readonly onAudit?: (line: string) => void
}

export function buildDaemonRpcDispatcher(deps: DaemonRpcDeps): RemoteRpcDispatcher {
  const entries: Array<[string, RpcMethodSpec]> = [
    ...buildSessionRpcMethods(deps),
    ...buildConversationRpcMethods(deps),
    ...buildConfigRpcMethods(deps),
    ...buildProviderAndResourceRpcMethods(deps),
  ]
  const methods = new Map<string, RpcMethodSpec>(entries)
  return createRpcDispatcher({
    methods,
    isControlEnabled: deps.isControlEnabled,
    onAudit: deps.onAudit,
  })
}
