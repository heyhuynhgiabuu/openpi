import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import type { DocumentReader, HookApi, ToolHookCall, ToolHooks } from '@earendil-works/pi-durable'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import type { ReviewAsk } from './reviewAsk'
import type { DurableUiGateHookBridge, GateSleep } from './uiGate'
import { canonicalizeLocalPath, checkProtectedPath } from '../../services/protectedPaths'
import { highRiskShellReason } from '../../services/highRisk'
import { checkRemoteProtectedPath, resolveToolPath } from './policyPath'

export interface DurablePolicyOptions {
  workspacePath?: string | null
  resolveWorkspace?: (conversationId: number) => string | null
  isRemote?: boolean
  isRemoteConversation?: (conversationId: number) => boolean
  resolvePolicyContext?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean }>
  fileTools?: readonly string[]
  shellTool?: string
  durableGate?: DurableUiGateHookBridge
  ask?: ReviewAsk
  /** Confirmation timeout in ms (defaults to 10 minutes). */
  timeoutMs?: number
  /** Optional extra read-only roots allowed for `read` scope checks (e.g. discovered skill dirs). */
  allowedReadRoots?: readonly string[]
  /** User agent dir (`~/.pi/agent`) whose `skills/` and `prompts/` are read-only allowed. */
  userAgentDir?: string
  /** Fail closed on file tools if workspacePath cannot be resolved (prevents restart bypass). */
  requireWorkspaceScope?: boolean
}

const DEFAULT_FILE_TOOLS = ['write', 'edit', 'read']
const DEFAULT_SHELL_TOOL = 'bash'
const DEFAULT_TIMEOUT_MS = 600_000
const BROWSER_SCRIPT_BLOCK = 'Blocked by desktop policy: browser script execution denied'
const SCRIPT_PREVIEW_MAX = 2048
const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'

function isUnderRoot(targetPath: string, rootDir: string): boolean {
  const norm = (value: string) => {
    const canonical = canonicalizeLocalPath(value)
    return CASE_INSENSITIVE_FS ? canonical.toLowerCase() : canonical
  }
  const rel = path.relative(norm(rootDir), norm(targetPath))
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(rel)
}

/** Read-only skill/prompt directories allowed for on-demand `read` outside the workspace. */
function isAllowedSkillRead(resolved: string, options: DurablePolicyOptions): boolean {
  if (options.isRemote) return false
  const home = homedir()
  const roots: string[] = [
    path.join(home, '.pi', 'agent', 'skills'),
    path.join(home, '.pi', 'agent', 'prompts'),
    path.join(home, '.agents', 'skills'),
  ]
  if (options.userAgentDir) {
    roots.push(path.join(options.userAgentDir, 'skills'))
    roots.push(path.join(options.userAgentDir, 'prompts'))
  }
  if (options.allowedReadRoots) {
    roots.push(...options.allowedReadRoots)
  }
  return roots.some((root) => isUnderRoot(resolved, root))
}

/** `mcp__<server>__evaluate_script` — the one MCP tool that executes arbitrary JS in a page. */
const MCP_EVALUATE_SCRIPT_RE = /^mcp__([A-Za-z0-9_]+)__evaluate_script$/

/** Read a string argument without trusting the caller's shape. */
function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * Map a tool call to the argument that names a filesystem path.
 * `write`/`read` use `path`, `edit` uses `filePath`; unknown tools contribute no path.
 */
function pathForCall(_name: string, args: Record<string, unknown>): string | undefined {
  return stringArg(args, 'path') ?? stringArg(args, 'filePath')
}

interface ConfirmationPlan {
  request: ExtensionUiRequest
  denyBlock: string
}

/**
 * Synchronous `ToolTask.beforeTool` policy check: blocks hard-protected paths unconditionally and
 * blocks high-risk shell commands. Soft/scope confirmations are handled in `planPolicyConfirmation`.
 */
export function beforeToolPolicy(
  call: ToolHookCall,
  options: DurablePolicyOptions = {}
): { block: string } | undefined {
  const fileTools = options.fileTools ?? DEFAULT_FILE_TOOLS
  const shellTool = options.shellTool ?? DEFAULT_SHELL_TOOL
  const args: Record<string, unknown> = call.arguments ?? {}

  if (fileTools.includes(call.name)) {
    const target = pathForCall(call.name, args)
    if (target) {
      if (options.requireWorkspaceScope && !options.workspacePath) {
        return { block: 'Blocked by desktop policy: workspace scope unavailable' }
      }
      const resolved = resolveToolPath(target, options.workspacePath, options.isRemote)
      const violation = options.isRemote
        ? checkRemoteProtectedPath(resolved, options.workspacePath ?? null)
        : checkProtectedPath(resolved, options.workspacePath ?? null)
      if (violation && violation.level === 'hard') {
        return { block: `Blocked by desktop policy: ${violation.reason} (${violation.rule})` }
      }
    }
  }

  if (call.name === shellTool) {
    const command = stringArg(args, 'command')
    const reason = command ? highRiskShellReason(command) : null
    if (reason) return { block: `Blocked by desktop policy: ${reason}` }
  }

  return undefined
}

function planPolicyConfirmation(
  call: ToolHookCall,
  options: DurablePolicyOptions,
  durable = false
): ConfirmationPlan | null {
  const scriptCall = MCP_EVALUATE_SCRIPT_RE.exec(call.name)
  if (scriptCall) {
    const args = call.arguments ?? {}
    const script =
      stringArg(args, 'function') ?? stringArg(args, 'script') ?? stringArg(args, 'code') ?? ''
    const request: ExtensionUiRequest = {
      id: randomUUID(),
      method: 'confirm',
      title: 'Allow the agent to run JavaScript in the browser?',
      message: `MCP server: ${scriptCall[1]}\n\n${script.slice(0, SCRIPT_PREVIEW_MAX)}`,
    }
    if (!durable) request.timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    return { request, denyBlock: BROWSER_SCRIPT_BLOCK }
  }

  const confirmTools = options.fileTools ?? DEFAULT_FILE_TOOLS
  if (!confirmTools.includes(call.name)) return null
  const target = pathForCall(call.name, call.arguments ?? {})
  if (!target) return null

  const resolved = resolveToolPath(target, options.workspacePath, options.isRemote)
  const violation = options.isRemote
    ? checkRemoteProtectedPath(resolved, options.workspacePath ?? null)
    : checkProtectedPath(resolved, options.workspacePath ?? null)
  if (!violation || (violation.level !== 'soft' && violation.level !== 'scope')) return null
  // Allow reading curated MEMORY.md inside the active workspace (writes/edits still prompt).
  if (
    call.name === 'read' &&
    violation.rule === 'pi-memory' &&
    options.workspacePath &&
    !options.isRemote &&
    isUnderRoot(resolved, options.workspacePath)
  ) {
    return null
  }
  if (
    call.name === 'read' &&
    violation.level === 'scope' &&
    isAllowedSkillRead(resolved, options)
  ) {
    return null
  }

  const request: ExtensionUiRequest = {
    id: randomUUID(),
    method: 'confirm',
    title: `Confirm ${call.name} on protected path`,
    message: `${violation.reason}\n\nPath: ${resolved}\nRule: ${violation.rule}`,
  }
  if (!durable) request.timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return {
    request,
    denyBlock: `Blocked by desktop policy: ${violation.reason} (${violation.rule}) — confirmation denied`,
  }
}

function confirmAnswerVerdict(
  answer: ExtensionUiResponse,
  denyBlock: string
): { block: string } | undefined {
  if (answer.cancelled !== true && answer.confirmed === true) return undefined
  return { block: denyBlock }
}

/**
 * Async `ToolTask.beforeTool` policy gate: runs unconditional hard/high-risk blocks first, then
 * prompts via `options.ask` for `soft`/`scope` protected-path violations (failing closed on deny/cancel).
 */
export async function evaluateToolPolicy(
  call: ToolHookCall,
  options: DurablePolicyOptions = {},
  signal?: AbortSignal
): Promise<{ block: string } | undefined> {
  const hardDecision = beforeToolPolicy(call, options)
  if (hardDecision) return hardDecision

  const plan = planPolicyConfirmation(call, options, Boolean(options.durableGate))
  if (!plan) return undefined

  if (!options.ask) {
    return { block: plan.denyBlock }
  }
  const answer = await options.ask(plan.request, signal)
  return confirmAnswerVerdict(answer, plan.denyBlock)
}

async function evaluateDurablePolicyHook(
  call: ToolHookCall,
  options: DurablePolicyOptions,
  api: HookApi,
  context: Context
): Promise<{ block: string } | { sleep: GateSleep } | undefined> {
  const hardDecision = beforeToolPolicy(call, options)
  if (hardDecision) return hardDecision

  const plan = planPolicyConfirmation(call, options, Boolean(options.durableGate))
  if (!plan) return undefined

  if (options.durableGate) {
    const signalKey = `policy:${call.id}`
    const answer = await options.durableGate.readDecision(api, signalKey, context)
    if (answer !== undefined) return confirmAnswerVerdict(answer, plan.denyBlock)
    return options.durableGate.park(
      {
        taskId: api.taskId,
        conversationId: api.conversationId,
        signalKey,
        request: plan.request,
      },
      context
    )
  }

  return evaluateToolPolicy(call, options, context.abortSignal)
}

/** The `ToolTask` hook registration the durable registry installs. */
export function policyToolHooks(options: DurablePolicyOptions = {}): ToolHooks {
  return {
    beforeTool: async (call, api, context) => {
      const convId = Number(api.conversationId)
      const askFn = options.ask
      const boundAsk = askFn
        ? (request: ExtensionUiRequest, signal?: AbortSignal) => askFn(request, signal, convId)
        : undefined
      if (options.resolvePolicyContext) {
        const resolved = await options.resolvePolicyContext(convId, api, context)
        return evaluateDurablePolicyHook(
          call,
          {
            ...options,
            ask: boundAsk,
            workspacePath: resolved.workspacePath,
            isRemote: resolved.isRemote,
          },
          api,
          context
        )
      }
      const resolvedWorkspace = options.resolveWorkspace
        ? options.resolveWorkspace(convId)
        : options.workspacePath
      const isRemote = options.isRemoteConversation
        ? options.isRemoteConversation(convId)
        : options.isRemote
      return evaluateDurablePolicyHook(
        call,
        { ...options, ask: boundAsk, workspacePath: resolvedWorkspace, isRemote },
        api,
        context
      )
    },
    afterTool: () => undefined,
  }
}
