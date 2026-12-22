import { SANDBOX_NETWORK_EGRESS_PREF_KEY } from '../../src/lib/policyPreferences'
import { createEgressProxy, type EgressProxyHandle } from './egressProxy'
import type { PermissionStore } from './permissionStore'

export interface MainEgressProxyDeps {
  getPref: (key: string) => string | null
  getPermissionStore: () => PermissionStore | null
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}

/**
 * Electron-main factory wiring the lazy loopback HTTP/CONNECT egress proxy to
 * `policy.sandbox_network_egress`, `PermissionStore`, and the Output log.
 */
export function createMainEgressProxy(deps: MainEgressProxyDeps): EgressProxyHandle {
  return createEgressProxy({
    isEnabled: () => deps.getPref(SANDBOX_NETWORK_EGRESS_PREF_KEY) === 'true',
    getRules: () => deps.getPermissionStore()?.listRules('local') ?? [],
    onBlocked: ({ host, port, reason }) => {
      deps.log('warn', `[network-sandbox] Blocked outbound request to ${host}:${port} (${reason})`)
    },
    onWarn: (message) => deps.log('warn', message),
  })
}
