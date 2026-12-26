import type { Context } from '@earendil-works/chord/context'
import type { JsonObject, ToolHookCall } from '@earendil-works/pi-durable'
import type {
  ConfirmRememberOption,
  ExtensionUiRequest,
  ExtensionUiResponse,
} from '../../../src/lib/extensionUiTypes'
import type { PermissionMode, PermissionScope } from '../../../src/lib/permissionTypes'
import { isLoopbackHost, userNavigationAllowed } from '../../services/urlPolicy'
import { highRiskShellReason } from '../../services/highRisk'
import { matchPermissionRule } from '../../services/permissionStore'
import {
  evaluateOrchestratorPlanHardPolicy,
  planOrchestratorBashGate,
  planOrchestratorMcpGate,
} from './orchestratorPolicy'
import type { PolicyGrantMeta } from './policyDoc'
import { checkPathViolation, makeConfirmGate, planFileToolPolicy } from './policyFileEval'
import { resolveToolPath } from './policyPath'
import {
  evaluateWebHardPolicy,
  isWebTool,
  planWebToolPolicy,
  type WebPolicyOptions,
} from './policyWebEval'
import type { DurableReviewOptions, ReviewDecision } from './review'
import { evaluateSubagentBounds } from './subagentPolicy'

export const DEFAULT_FILE_TOOLS = ['write', 'edit', 'read'] as const
export const DEFAULT_SHELL_TOOL = 'bash'
export const DEFAULT_POLICY_TIMEOUT_MS = 600_000
const BROWSER_NAV_TOOL = 'browser_navigate_page'
const MCP_TOOL_RE = /^mcp__([A-Za-z0-9_-]+?)__(.+)$/
const MCP_EVALUATE_SCRIPT_RE = /^mcp__([A-Za-z0-9_-]+)__evaluate_script$/
const PREVIEW_MAX = 2048

export interface PolicyEvalContext extends WebPolicyOptions {
  workspacePath?: string | null
  isRemote?: boolean
  isGondolin?: boolean
  canonicalRemotePath?: string | null
  fileTools?: readonly string[]
  shellTool?: string
  timeoutMs?: number
  allowedReadRoots?: readonly string[]
  isReadOnlyAttachmentCall?: boolean
  userAgentDir?: string
  requireWorkspaceScope?: boolean
  durable?: boolean
  mode?: PermissionMode
  review?: DurableReviewOptions
  gateBrowserNavigation?: boolean
  orchestratorPlanMode?: boolean
  orchestratorSubagentReadonly?: boolean
  conversationId?: number
  signal?: AbortSignal
  ctx?: Context
}

export type UnifiedPolicyPlan =
  | { kind: 'allow'; arguments?: JsonObject }
  | { kind: 'block'; reason: string }
  | {
      kind: 'gate'
      signalKey: string
      request: ExtensionUiRequest
      grantMeta?: PolicyGrantMeta
      /** True only for ordinary review gates without soft/scope protected-path violations or explicit `ask` rules. */
      skipPreApplyEligible?: boolean
      evaluate: (answer: ExtensionUiResponse) => ReviewDecision
    }

const stringArg = (args: Record<string, unknown>, key: string): string | undefined =>
  typeof args[key] === 'string' ? args[key] : undefined

export const pathForCall = (args: Record<string, unknown>): string | undefined =>
  stringArg(args, 'path') ?? stringArg(args, 'filePath')

/** Synchronous hard-invariant check (unconditional across all modes including YOLO). */
export function evaluateHardPolicy(
  call: ToolHookCall,
  options: PolicyEvalContext = {}
): { block: string } | undefined {
  const earlyBlock =
    evaluateSubagentBounds(call, options.policyDoc?.presetBounds) ??
    evaluateOrchestratorPlanHardPolicy(
      call,
      options.orchestratorPlanMode,
      options.orchestratorSubagentReadonly
    ) ??
    evaluateWebHardPolicy(call, options) ??
    (options.isGondolin && MCP_TOOL_RE.test(call.name)
      ? {
          block: 'Blocked by policy: host MCP tools are disabled inside Gondolin micro-VM sessions',
        }
      : undefined)
  if (earlyBlock) return earlyBlock

  const fileTools = options.fileTools ?? DEFAULT_FILE_TOOLS
  const shellTool = options.shellTool ?? DEFAULT_SHELL_TOOL
  const args: Record<string, unknown> = call.arguments ?? {}

  if (fileTools.includes(call.name)) {
    const target = pathForCall(args)
    if (target) {
      if (options.requireWorkspaceScope && !options.workspacePath) {
        return { block: 'Blocked by desktop policy: workspace scope unavailable' }
      }
      const resolved = resolveToolPath(
        target,
        options.workspacePath,
        options.isRemote,
        options.isGondolin
      )
      const violation = checkPathViolation(resolved, {
        ...options,
        isReadOnlyAttachmentCall: call.name === 'read',
      })
      if (
        violation &&
        (violation.level === 'hard' || (options.isGondolin && violation.level === 'scope'))
      ) {
        return { block: `Blocked by desktop policy: ${violation.reason} (${violation.rule})` }
      }
    }
  }

  if (call.name === shellTool) {
    const command = stringArg(args, 'command')
    const reason = command ? highRiskShellReason(command) : null
    if (reason) return { block: `Blocked by desktop policy: ${reason}` }
  }

  if (call.name === BROWSER_NAV_TOOL && options.gateBrowserNavigation) {
    const url = stringArg(args, 'url')
    const verdict = url ? userNavigationAllowed(url) : null
    if (verdict?.type === 'blocked')
      return { block: `Blocked by desktop policy: ${verdict.reason}` }
  }
  return undefined
}

/**
 * Unified async policy evaluation (`coca.policy` + `coca.review` + legacy `browser_url` gate):
 * Hard invariants > Explicit rules (`deny` > `ask` > `allow`) > Conversation grants > Mode default.
 */
export async function planUnifiedPolicy(
  call: ToolHookCall,
  options: PolicyEvalContext
): Promise<UnifiedPolicyPlan> {
  const hard = evaluateHardPolicy(call, options)
  if (hard) return { kind: 'block', reason: hard.block }

  const scope: PermissionScope = options.isRemote ? 'remote' : 'local'
  const rules = options.permissionStore?.listRules(scope) ?? []
  const doc = options.policyDoc ?? {}
  const resolvedMode: PermissionMode =
    doc.modeOverride ?? options.mode ?? options.permissionStore?.getDefaultMode(scope) ?? 'scoped'
  const mode: PermissionMode =
    doc.presetBounds?.readonly === true && resolvedMode === 'yolo' ? 'scoped' : resolvedMode
  const modeEngineActive = Boolean(
    options.permissionStore || options.mode || doc.modeOverride !== undefined
  )
  const args: Record<string, unknown> = call.arguments ?? {}
  const makeConfirm = (
    title: string,
    message: string,
    denyBlock: string,
    rememberOptions?: ConfirmRememberOption[],
    grantMeta?: PolicyGrantMeta
  ) =>
    makeConfirmGate(
      call.id,
      title,
      message,
      denyBlock,
      options,
      DEFAULT_POLICY_TIMEOUT_MS,
      rememberOptions,
      grantMeta
    )

  // 1. In-app browser navigation & coca.web
  if (isWebTool(call.name)) return planWebToolPolicy(call, mode, options, makeConfirm)
  if (call.name === BROWSER_NAV_TOOL && options.gateBrowserNavigation) {
    const rawUrl = stringArg(args, 'url')
    if (!rawUrl) return { kind: 'allow' }
    const verdict = userNavigationAllowed(rawUrl)
    if (verdict.type === 'blocked') return { kind: 'block', reason: verdict.reason }
    const parsed = new URL(verdict.url)
    const origin = parsed.origin
    const ruleAction = matchPermissionRule(rules, scope, 'browser_url', origin)
    if (ruleAction === 'deny') {
      return {
        kind: 'block',
        reason: `Blocked by permission rule: navigation to ${origin} is denied.`,
      }
    }
    if (
      ruleAction === 'allow' ||
      (ruleAction !== 'ask' &&
        (doc.allowedOrigins?.includes(origin) ||
          isLoopbackHost(parsed.hostname) ||
          mode === 'yolo'))
    ) {
      return { kind: 'allow' }
    }
    const navRemember: ConfirmRememberOption[] | undefined =
      ruleAction === 'ask'
        ? undefined
        : [
            { scope: 'conversation', label: 'Allow for conversation' },
            { scope: 'always', label: 'Always allow' },
          ]
    return makeConfirm(
      `Allow the agent to open ${origin}?`,
      `URL: ${verdict.url}`,
      `Navigation to ${origin} denied by the user.`,
      navRemember,
      navRemember ? { kind: 'origin', origin, scope } : undefined
    )
  }

  // 2. External MCP tools
  const mcpMatch = MCP_TOOL_RE.exec(call.name)
  if (mcpMatch) {
    const ruleAction = matchPermissionRule(rules, scope, 'mcp_tool', call.name)
    if (ruleAction === 'deny') {
      return {
        kind: 'block',
        reason: `Blocked by permission rule: MCP tool ${call.name} is denied.`,
      }
    }
    if (options.orchestratorPlanMode) {
      return planOrchestratorMcpGate(call.name, mcpMatch[1] ?? '', mcpMatch[2] ?? '', makeConfirm)
    }
    if (
      ruleAction === 'allow' ||
      (ruleAction !== 'ask' && doc.allowedMcpTools?.includes(call.name))
    ) {
      return { kind: 'allow' }
    }
    const isEval = MCP_EVALUATE_SCRIPT_RE.test(call.name)
    if ((!isEval && !modeEngineActive) || (mode === 'yolo' && ruleAction !== 'ask')) {
      return { kind: 'allow' }
    }
    const remember: ConfirmRememberOption[] | undefined =
      ruleAction === 'ask'
        ? undefined
        : isEval
          ? [{ scope: 'conversation', label: 'Allow for conversation' }]
          : [
              { scope: 'conversation', label: 'Allow for conversation' },
              { scope: 'always', label: 'Always allow' },
            ]
    const script = isEval
      ? (stringArg(args, 'function') ?? stringArg(args, 'script') ?? stringArg(args, 'code') ?? '')
      : ''
    return makeConfirm(
      isEval ? 'Allow the agent to run JavaScript in the browser?' : `Allow MCP tool ${call.name}?`,
      isEval
        ? `MCP server: ${mcpMatch[1]}\n\n${script.slice(0, PREVIEW_MAX)}`
        : `Server: ${mcpMatch[1]}\nTool: ${mcpMatch[2]}`,
      isEval
        ? 'Blocked by desktop policy: browser script execution denied'
        : `Blocked by desktop policy: MCP tool ${call.name} denied`,
      remember,
      remember ? { kind: 'mcp_tool', toolName: call.name, scope } : undefined
    )
  }

  const shellTool = options.shellTool ?? DEFAULT_SHELL_TOOL
  if (call.name === shellTool) {
    const command = stringArg(args, 'command') ?? ''
    if (options.orchestratorPlanMode) {
      return planOrchestratorBashGate(command, call.arguments, mode, makeConfirm)
    }
    return mode !== 'strict'
      ? { kind: 'allow' }
      : makeConfirm(
          'Allow shell command?',
          command.slice(0, PREVIEW_MAX),
          'Blocked by desktop policy: shell command denied'
        )
  }
  const fileTools = options.fileTools ?? DEFAULT_FILE_TOOLS
  const target = fileTools.includes(call.name) ? pathForCall(args) : undefined
  if (!target) return { kind: 'allow' }
  return planFileToolPolicy({ call, target, options, scope, mode, rules, doc, makeConfirm })
}
