import type { SandboxStatus } from '../../src/lib/permissionTypes'
import { createGondolinVmPool, type GondolinVmPool } from '../pi/durable/gondolinPool'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { EgressProxyHandle } from '../services/egressProxy'
import { createMainEgressProxy } from '../services/egressProxyLifecycle'
import type { GondolinSecretStore } from '../services/gondolinSecretStore'
import type { PermissionStore } from '../services/permissionStore'
import type { SessionIndexStore } from './sessionIndex'

export interface MainGondolinHandle {
  readonly pool: GondolinVmPool
  readonly egressProxy: EgressProxyHandle
  getConversationSandboxStatus(
    harness: MultiDurableHarness | null,
    conversationId: number
  ): Promise<SandboxStatus | null>
  evictConversation(conversationId: number): Promise<void>
  close(): Promise<void>
}

export function createMainGondolinHandle(deps: {
  egressProxy?: EgressProxyHandle
  sessionIndex: SessionIndexStore
  gondolinPool?: GondolinVmPool
  gondolinSecretStore?: GondolinSecretStore
  permissionStore?: PermissionStore
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): MainGondolinHandle {
  const egressProxy =
    deps.egressProxy ??
    createMainEgressProxy({
      getPref: (key) => deps.sessionIndex.getPref(key),
      getPermissionStore: () => deps.permissionStore ?? null,
      log: deps.log,
    })
  const pool =
    deps.gondolinPool ??
    createGondolinVmPool({
      secretStore: deps.gondolinSecretStore,
      getEgressRules: () => deps.permissionStore?.listRules('local') ?? [],
      onWarn: (message) => deps.log('warn', message),
    })

  const unsubSecrets = deps.gondolinSecretStore?.onChange(() => {
    void pool.evictAll().catch(() => undefined)
  })
  const unsubPerms = deps.permissionStore?.onChange(() => {
    void pool.evictAll().catch(() => undefined)
  })

  return {
    pool,
    egressProxy,
    async getConversationSandboxStatus(harness, conversationId) {
      if (!harness) return null
      const isGondolin = await harness.isGondolinConversation(conversationId).catch(() => false)
      return isGondolin ? pool.getActiveSandboxStatus(conversationId) : null
    },
    evictConversation: (conversationId) => pool.evictConversation(conversationId),
    async close() {
      unsubSecrets?.()
      unsubPerms?.()
      await Promise.allSettled([pool.closeAll(), egressProxy.stop()])
    },
  }
}
