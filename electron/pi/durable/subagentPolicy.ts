import type { ConversationId, ToolHookCall, Tx } from '@earendil-works/pi-durable'
import { ConversationPolicyDoc } from './policyDoc'
import type { SubagentPreset } from './subagentAgents'

/**
 * Out-of-band capability ceilings persisted on child subagent conversations.
 * Uses `type` (not `interface`) for `defineDoc<T extends JsonObject>` compatibility.
 */
export type SubagentPolicyBounds = {
  presetName?: string
  readonly?: boolean
  allowedTools?: string[]
  disallowedTools?: string[]
  allowedSkills?: string[]
  denyMcp?: boolean
  denyBrowser?: boolean
}

const READONLY_ALLOWED_TOOLS = ['read'] as const
const MCP_PREFIX_RE = /^mcp__/

/** Derive immutable capability bounds from a discovered subagent preset. */
export function buildSubagentPolicyBounds(
  preset: SubagentPreset | undefined
): SubagentPolicyBounds | undefined {
  if (!preset) return undefined

  if (preset.readonly) {
    const bounds: SubagentPolicyBounds = {
      presetName: preset.name,
      readonly: true,
      allowedTools: [...READONLY_ALLOWED_TOOLS],
      denyMcp: true,
      denyBrowser: true,
    }
    if (preset.disallowedTools?.length) bounds.disallowedTools = [...preset.disallowedTools]
    if (preset.skills?.length) bounds.allowedSkills = [...preset.skills]
    return bounds
  }

  const bounds: SubagentPolicyBounds = { presetName: preset.name }
  const hasExplicitTools = preset.tools !== undefined
  const disallowed = new Set(preset.disallowedTools ?? [])
  const declaredTools =
    preset.tools?.filter(
      (tool) => tool !== 'subagent' && !tool.startsWith('subagent_') && !disallowed.has(tool)
    ) ?? []
  if (hasExplicitTools) {
    bounds.allowedTools = [...declaredTools]
  }
  if (disallowed.size > 0) {
    bounds.disallowedTools = [...disallowed]
  }
  const hasMcp = declaredTools.some((tool) => MCP_PREFIX_RE.test(tool))
  const hasBrowser = declaredTools.some((tool) => tool.startsWith('browser_'))
  if (preset.denyMcp === true || (hasExplicitTools && !hasMcp)) {
    bounds.denyMcp = true
  }
  if (preset.denyBrowser === true || (hasExplicitTools && !hasBrowser)) {
    bounds.denyBrowser = true
  }
  if (preset.skills?.length) bounds.allowedSkills = [...preset.skills]
  return bounds
}

/** Persist preset policy bounds on a newly created child conversation inside its creation tx. */
export async function writeSubagentPresetBounds(
  tx: Tx,
  conversationId: ConversationId,
  preset: SubagentPreset | undefined
): Promise<void> {
  const bounds = buildSubagentPolicyBounds(preset)
  if (!bounds) return
  const draft = await tx.doc(ConversationPolicyDoc, conversationId)
  draft.presetBounds = bounds
  if (bounds.readonly) {
    delete draft.allowedReadPaths
    delete draft.allowedWritePaths
    delete draft.allowedMcpTools
    delete draft.allowedOrigins
    delete draft.allowedWebHosts
  } else {
    if (bounds.denyMcp) delete draft.allowedMcpTools
    if (bounds.denyBrowser) delete draft.allowedOrigins
  }
}

/**
 * Unconditional out-of-band policy ceiling evaluated inside `evaluateHardPolicy`
 * (runs BEFORE YOLO mode, permission rules, and conversation grants — also blocks nested `codemode` calls).
 */
export function evaluateSubagentBounds(
  call: ToolHookCall,
  bounds: SubagentPolicyBounds | undefined
): { block: string } | undefined {
  if (!bounds) return undefined
  const label = bounds.presetName ?? 'subagent'

  if (bounds.disallowedTools?.includes(call.name)) {
    return {
      block: `Blocked by subagent policy: tool "${call.name}" is disallowed for preset "${label}".`,
    }
  }
  if (bounds.readonly) {
    const allowed = READONLY_ALLOWED_TOOLS.some((name) => name === call.name)
    if (!allowed) {
      return {
        block: `Blocked by subagent policy: read-only preset "${label}" does not allow "${call.name}".`,
      }
    }
    return undefined
  }

  if (bounds.denyBrowser && call.name.startsWith('browser_')) {
    return {
      block: `Blocked by subagent policy: browser tools are disabled for preset "${label}".`,
    }
  }
  if (bounds.denyMcp && MCP_PREFIX_RE.test(call.name)) {
    return {
      block: `Blocked by subagent policy: external MCP tools are disabled for preset "${label}".`,
    }
  }
  if (bounds.allowedTools !== undefined && !bounds.allowedTools.includes(call.name)) {
    return {
      block: `Blocked by subagent policy: tool "${call.name}" is not permitted for preset "${label}".`,
    }
  }
  return undefined
}
