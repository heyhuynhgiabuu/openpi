import type { ToolHookCall } from '@earendil-works/pi-durable'
import type { ConfirmRememberOption } from '../../../src/lib/extensionUiTypes'
import type { PermissionMode } from '../../../src/lib/permissionTypes'
import { evaluateEgressHost } from '../../services/egressPolicy'
import { matchPermissionRule, type PermissionStore } from '../../services/permissionStore'
import { parseWebFetchUrl } from '../../services/webFetch'
import type { WebSearchTarget } from '../../services/webSearchStore'
import type { ConversationPolicyState, PolicyGrantMeta } from './policyDoc'

export type { WebSearchTarget }

export const WEB_FETCH_TOOL = 'web_fetch'
export const WEB_SEARCH_TOOL = 'web_search'

export interface WebPolicyOptions {
  permissionStore?: PermissionStore
  policyDoc?: ConversationPolicyState
  isSandboxNetworkEgressEnabled?: () => boolean
  getWebSearchTarget?: () => WebSearchTarget | null
}

export interface ApprovedSearchTargetTracker {
  record(conversationId: number, callId: string, target: WebSearchTarget): void
  consume(conversationId: number, callId: string): WebSearchTarget | undefined
}

export function createApprovedSearchTargetTracker(maxEntries = 128): ApprovedSearchTargetTracker {
  const entries = new Map<string, WebSearchTarget>()
  const keyOf = (conversationId: number, callId: string) => `${conversationId}:${callId}`
  return {
    record(conversationId, callId, target) {
      const key = keyOf(conversationId, callId)
      if (entries.has(key)) entries.delete(key)
      entries.set(key, target)
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next()
        if (oldest.done) break
        entries.delete(oldest.value)
      }
    },
    consume(conversationId, callId) {
      const key = keyOf(conversationId, callId)
      const target = entries.get(key)
      if (target !== undefined) entries.delete(key)
      return target
    },
  }
}

export function formatDisplaySearchHost(target: WebSearchTarget): string {
  return target.port === 80 || target.port === 443 ? target.host : `${target.host}:${target.port}`
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

export function isWebTool(name: string): boolean {
  return name === WEB_FETCH_TOOL || name === WEB_SEARCH_TOOL
}

export function checkWebSearchTargetHardPolicy(
  target: WebSearchTarget | null,
  options: Pick<WebPolicyOptions, 'permissionStore' | 'isSandboxNetworkEgressEnabled'>
): { block: string } | undefined {
  const localRules = options.permissionStore?.listRules('local') ?? []
  if (target && matchPermissionRule(localRules, 'local', 'network_host', target.host) === 'deny') {
    return { block: `Blocked by permission rule: search host ${target.host} is denied.` }
  }
  if (options.isSandboxNetworkEgressEnabled?.() === true) {
    if (!target) {
      return { block: 'Blocked by network egress sandbox: search provider host unavailable.' }
    }
    const decision = evaluateEgressHost(target.host, target.port, localRules)
    if (!decision.allowed) {
      return {
        block: `Blocked by network egress sandbox: ${target.host}:${target.port} (${decision.reason}). Add an Allow rule under Settings → Permissions → Network Egress.`,
      }
    }
  }
  return undefined
}

export function assertWebSearchConfigAllowed(
  cfg: WebSearchTarget,
  opts: {
    permissionStore?: PermissionStore
    isSandboxNetworkEgressEnabled?: () => boolean
    approvedTarget?: WebSearchTarget
  }
): void {
  const blocked = checkWebSearchTargetHardPolicy(cfg, opts)
  if (blocked) throw new Error(blocked.block)
  if (
    opts.approvedTarget &&
    (opts.approvedTarget.provider !== cfg.provider ||
      opts.approvedTarget.host !== cfg.host ||
      opts.approvedTarget.port !== cfg.port)
  ) {
    throw new Error(
      `Web search provider changed after approval (${formatDisplaySearchHost(opts.approvedTarget)} -> ${formatDisplaySearchHost(cfg)}). Retry the search.`
    )
  }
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

  return checkWebSearchTargetHardPolicy(options.getWebSearchTarget?.() ?? null, options)
}

export function planWebToolPolicy<T extends { kind: 'gate'; signalKey: string }>(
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

  const target = options.getWebSearchTarget?.() ?? null
  if (!target) {
    return { kind: 'block', reason: 'No web search provider is configured.' }
  }
  const ruleAction = matchPermissionRule(localRules, 'local', 'network_host', target.host)
  if (ruleAction === 'deny') {
    return {
      kind: 'block',
      reason: `Blocked by permission rule: search host ${target.host} is denied.`,
    }
  }
  if (mode === 'strict' || ruleAction === 'ask') {
    const query = stringArg(args, 'query').trim()
    const gate = makeConfirm(
      'Allow the agent to run a web search?',
      `Query: ${query}\nProvider host: ${formatDisplaySearchHost(target)}`,
      'Web search denied by the user.'
    )
    return {
      ...gate,
      signalKey: `${gate.signalKey}:web_search:${target.provider}:${target.host}:${target.port}`,
    }
  }
  return { kind: 'allow' }
}
