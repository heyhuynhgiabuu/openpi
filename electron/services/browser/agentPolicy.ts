/**
 * agentPolicy.ts — pure navigation policy for agent-driven browser control.
 * Loopback is always allowed (deliberate simplification, per the decision
 * doc); other http(s) origins require an explicit user grant. The grant set
 * is per conversation and held by browserAgentBridge — this module only
 * decides and builds the ask. No Electron imports.
 */
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import { isLoopbackHost, userNavigationAllowed } from './browserPolicy'

export type AgentNavigationVerdict =
  | { type: 'allow'; url: string }
  | { type: 'ask'; url: string; origin: string }
  | { type: 'block'; reason: string }

export const AGENT_NAV_ALLOW_ONCE = 'Allow once'
export const AGENT_NAV_ALLOW_CONVERSATION = 'Allow for this conversation'
export const AGENT_NAV_DENY = 'Deny'

export type AgentNavGrant = 'allow-once' | 'allow-conversation' | 'deny'

/**
 * Decide whether the agent may navigate the guest view to `input`. Syntax,
 * scheme and userinfo are first screened by the shared userNavigationAllowed
 * (file:/javascript:/credential URLs never reach the ask).
 */
export function checkAgentNavigation(
  input: string,
  grants: ReadonlySet<string>
): AgentNavigationVerdict {
  const verdict = userNavigationAllowed(input)
  if (verdict.type === 'blocked') return { type: 'block', reason: verdict.reason }
  let parsed: URL
  try {
    parsed = new URL(verdict.url)
  } catch {
    return { type: 'block', reason: `"${input}" is not a valid address.` }
  }
  const origin = parsed.origin
  if (isLoopbackHost(parsed.hostname) || grants.has(origin)) {
    return { type: 'allow', url: verdict.url }
  }
  return { type: 'ask', url: verdict.url, origin }
}

/** The 3-way select sent through the ReviewAsk gate for a non-loopback origin. */
export function buildAgentNavRequest(id: string, origin: string): ExtensionUiRequest {
  return {
    id,
    method: 'select',
    title: `Allow the agent to open ${origin}?`,
    options: [AGENT_NAV_ALLOW_ONCE, AGENT_NAV_ALLOW_CONVERSATION, AGENT_NAV_DENY],
  }
}

/** Map a select response to a grant; cancel/timeout/unknown answers deny. */
export function interpretAgentNavResponse(response: ExtensionUiResponse): AgentNavGrant {
  if (response.cancelled === true) return 'deny'
  if (response.value === AGENT_NAV_ALLOW_ONCE) return 'allow-once'
  if (response.value === AGENT_NAV_ALLOW_CONVERSATION) return 'allow-conversation'
  return 'deny'
}
