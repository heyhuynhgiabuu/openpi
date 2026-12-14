import { randomUUID } from 'node:crypto'
import type { Context } from '@earendil-works/chord/context'
import type { DocumentReader, ToolHookCall, ToolHooks } from '@earendil-works/pi-durable'
import type { ExtensionUiRequest } from '../../../src/lib/extensionUiTypes'
import type { ReviewAsk } from './reviewAsk'
import { checkProtectedPath } from '../../services/protectedPaths'
import { highRiskShellReason } from '../../services/highRisk'
import { checkRemoteProtectedPath, resolveToolPath } from './policyPath'

/** Policy decisions the durable runtime must honor, mirroring the SDK-path gates in Electron main. */
export interface DurablePolicyOptions {
  /** Active workspace root; paths outside it are scope violations. */
  workspacePath?: string | null
  /** Optional dynamic workspace resolver for a multi-conversation Harness. */
  resolveWorkspace?: (conversationId: number) => string | null
  /** Optional remote-workspace flag (disables host `os.homedir()` / host `path.resolve()`). */
  isRemote?: boolean
  /** Optional dynamic remote-workspace predicate for a multi-conversation Harness. */
  isRemoteConversation?: (conversationId: number) => boolean
  /** Optional async context resolver (hydrates WorkspaceEnvDoc on restart recovery). */
  resolvePolicyContext?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean }>
  /** Tools whose file arguments are checked against protected paths. */
  fileTools?: readonly string[]
  /** Tool whose `command` argument is checked against the high-risk shell patterns. */
  shellTool?: string
  /** Optional confirmation prompt for `soft` and `scope` protected-path violations. */
  ask?: ReviewAsk
  /** Confirmation timeout in ms (defaults to 10 minutes). */
  timeoutMs?: number
}

const DEFAULT_FILE_TOOLS = ['write', 'edit', 'read']
const DEFAULT_MUTATING_FILE_TOOLS = ['write', 'edit']
const DEFAULT_SHELL_TOOL = 'bash'
const DEFAULT_TIMEOUT_MS = 600_000
const BROWSER_SCRIPT_BLOCK = 'Blocked by desktop policy: browser script execution denied'
const SCRIPT_PREVIEW_MAX = 2048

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
function pathForCall(name: string, args: Record<string, unknown>): string | undefined {
  return stringArg(args, 'path') ?? stringArg(args, 'filePath')
}

/**
 * Synchronous `ToolTask.beforeTool` policy check: blocks hard-protected paths unconditionally and
 * blocks high-risk shell commands. Soft/scope write/edit confirmations are handled in `evaluateToolPolicy`.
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

  // An MCP `evaluate_script` call (any server) runs arbitrary JavaScript inside a browser page
  // with no path to scope-check — it needs an explicit per-call confirmation, denied by default.
  const scriptCall = MCP_EVALUATE_SCRIPT_RE.exec(call.name)
  if (scriptCall) {
    if (!options.ask) return { block: BROWSER_SCRIPT_BLOCK }
    const args = call.arguments ?? {}
    const script =
      stringArg(args, 'function') ?? stringArg(args, 'script') ?? stringArg(args, 'code') ?? ''
    const answer = await options.ask(
      {
        id: randomUUID(),
        method: 'confirm',
        title: 'Allow the agent to run JavaScript in the browser?',
        message: `MCP server: ${scriptCall[1]}\n\n${script.slice(0, SCRIPT_PREVIEW_MAX)}`,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      },
      signal
    )
    if (answer.cancelled !== true && answer.confirmed === true) return undefined
    return { block: BROWSER_SCRIPT_BLOCK }
  }

  if (!options.ask) return undefined
  const confirmTools = options.fileTools ?? DEFAULT_MUTATING_FILE_TOOLS
  if (!confirmTools.includes(call.name)) return undefined

  const target = pathForCall(call.name, call.arguments ?? {})
  if (!target) return undefined

  const resolved = resolveToolPath(target, options.workspacePath, options.isRemote)
  const violation = options.isRemote
    ? checkRemoteProtectedPath(resolved, options.workspacePath ?? null)
    : checkProtectedPath(resolved, options.workspacePath ?? null)
  if (!violation || (violation.level !== 'soft' && violation.level !== 'scope')) {
    return undefined
  }

  const answer = await options.ask(
    {
      id: randomUUID(),
      method: 'confirm',
      title: `Confirm ${call.name} on protected path`,
      message: `${violation.reason}\n\nPath: ${resolved}\nRule: ${violation.rule}`,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    },
    signal
  )
  if (answer.cancelled !== true && answer.confirmed === true) return undefined
  return {
    block: `Blocked by desktop policy: ${violation.reason} (${violation.rule}) — confirmation denied`,
  }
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
        return evaluateToolPolicy(
          call,
          {
            ...options,
            ask: boundAsk,
            workspacePath: resolved.workspacePath,
            isRemote: resolved.isRemote,
          },
          context.abortSignal
        )
      }
      const resolvedWorkspace = options.resolveWorkspace
        ? options.resolveWorkspace(convId)
        : options.workspacePath
      const isRemote = options.isRemoteConversation
        ? options.isRemoteConversation(convId)
        : options.isRemote
      return evaluateToolPolicy(
        call,
        { ...options, ask: boundAsk, workspacePath: resolvedWorkspace, isRemote },
        context.abortSignal
      )
    },
    afterTool: () => undefined,
  }
}
