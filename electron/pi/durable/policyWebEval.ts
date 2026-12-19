import type { ToolHookCall } from '@earendil-works/pi-durable'
import type { ConfirmRememberOption } from '../../../src/lib/extensionUiTypes'
import type { PermissionMode } from '../../../src/lib/permissionTypes'
import { evaluateEgressHost } from '../../services/egressPolicy'
import { matchPermissionRule, type PermissionStore } from '../../services/permissionStore'
import { parseWebFetchUrl } from '../../services/webFetch'
import type { ConversationPolicyState, PolicyGrantMeta } from './policyDoc'

export const WEB_FETCH_TOOL = 'web_fetch'
export const WEB_SEARCH_TOOL = 'web_search'

export interface WebPolicyOptions {
  permissionStore?: PermissionStore
  policyDoc?: ConversationPolicyState
  isSandboxNetworkEgressEnabled?: () => boolean
  getWebSearchHost?: () => string | null
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

export function isWebTool(name: string): boolean {
  return name === WEB_FETCH_TOOL || name === WEB_SEARCH_TOOL
}

/**
 * Unconditional hard-invariant checks for `openpi.web` (evaluated across ALL modes including YOLO).
 * Always reads `network_host` rules under `scope: 'local'` because `web_fetch`/`web_search`
 * execute on the desktop host network (even inside remote SSH conversations).
 */
export function evaluateWebHardPolicy(
  call: ToolHookCall,
  options: WebPolicyOptions
): { block: string } | undefined {
  if (!isWebTool(call.name)) return undefined
  const localRules = options.permissionStore?.listRules('local') ?? []
  const args: Record<string, unknown> = call.arguments ?? {}

  if (call.name === WEB_FETCH_TOOL) {
    const rawUrl = stringArg(args, 'url')
    if (!rawUrl) return undefined
    const parsed = parseWebFetchUrl(rawUrl)
    if (!parsed.ok) return { block: `Blocked by desktop policy: ${parsed.reason}` }
    const { host, port } = parsed.value
    const ruleAction = matchPermissionRule(localRules, 'local', 'network_host', host)
    if (ruleAction === 'deny') {
      return { block: `Blocked by permission rule: host ${host} is denied.` }
    }
    if (options.isSandboxNetworkEgressEnabled?.() === true) {
      const decision = evaluateEgressHost(host, port, localRules)
      if (!decision.allowed) {
        return {
          block: `Blocked by network egress sandbox: ${host}:${port} (${decision.reason}). Add an Allow rule under Settings → Permissions → Network Egress.`,
        }
      }
    }
    return undefined
  }

  const searchHost = options.getWebSearchHost?.() ?? null
  if (
    searchHost &&
    matchPermissionRule(localRules, 'local', 'network_host', searchHost) === 'deny'
  ) {
    return { block: `Blocked by permission rule: search host ${searchHost} is denied.` }
  }
  return undefined
}

export function planWebToolPolicy<T>(
  call: ToolHookCall,
  mode: PermissionMode,
  options: WebPolicyOptions,
  makeConfirm: (
    title: string,
    message: string,
    denyBlock: string,
    rememberOptions?: ConfirmRememberOption[],
    grantMeta?: PolicyGrantMeta
  ) => T
): { kind: 'allow' } | { kind: 'block'; reason: string } | T {
  const localRules = options.permissionStore?.listRules('local') ?? []
  const args: Record<string, unknown> = call.arguments ?? {}

  if (call.name === WEB_FETCH_TOOL) {
    const rawUrl = stringArg(args, 'url')
    if (!rawUrl) return { kind: 'allow' }
    const parsed = parseWebFetchUrl(rawUrl)
    if (!parsed.ok) return { kind: 'block', reason: `Blocked by desktop policy: ${parsed.reason}` }
    const { host, url } = parsed.value
    const ruleAction = matchPermissionRule(localRules, 'local', 'network_host', host)
    if (ruleAction === 'deny') {
      return { kind: 'block', reason: `Blocked by permission rule: host ${host} is denied.` }
    }
    if (ruleAction === 'allow') return { kind: 'allow' }
    if (ruleAction !== 'ask' && options.policyDoc?.allowedWebHosts?.includes(host)) {
      return { kind: 'allow' }
    }
    if (ruleAction !== 'ask' && mode === 'yolo') return { kind: 'allow' }
    const canRememberAlways = host.includes('.')
    const rememberOptions: ConfirmRememberOption[] | undefined =
      ruleAction === 'ask'
        ? undefined
        : canRememberAlways
          ? [
              { scope: 'conversation', label: 'Allow for conversation' },
              { scope: 'always', label: 'Always allow host' },
            ]
          : [{ scope: 'conversation', label: 'Allow for conversation' }]
    return makeConfirm(
      `Allow the agent to fetch ${host}?`,
      `URL: ${url.href}`,
      `Web fetch to ${host} denied by the user.`,
      rememberOptions,
      rememberOptions ? { kind: 'web_host', host, scope: 'local' } : undefined
    )
  }

  const query = stringArg(args, 'query').trim()
  const searchHost = options.getWebSearchHost?.() ?? null
  const ruleAction = searchHost
    ? matchPermissionRule(localRules, 'local', 'network_host', searchHost)
    : null
  if (ruleAction === 'deny') {
    return {
      kind: 'block',
      reason: `Blocked by permission rule: search host ${searchHost} is denied.`,
    }
  }
  if (mode === 'strict' || ruleAction === 'ask') {
    const hostLine = searchHost ? `\nProvider host: ${searchHost}` : ''
    return makeConfirm(
      'Allow the agent to run a web search?',
      `Query: ${query}${hostLine}`,
      'Web search denied by the user.'
    )
  }
  return { kind: 'allow' }
}
