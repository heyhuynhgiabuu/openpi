import type { Context } from '@earendil-works/chord/context'
import type { DocumentReader, HookApi, ToolHookCall, ToolHooks } from '@earendil-works/pi-durable'
import type { ExtensionUiRequest } from '../../../src/lib/extensionUiTypes'
import type { PermissionMode } from '../../../src/lib/permissionTypes'
import type { PermissionStore } from '../../services/permissionStore'
import { conversationIdOf } from './ids'
import { isSplitOrchestrator, OrchestratorDoc } from './orchestratorDoc'
import { readConversationPolicy, type ConversationPolicyState } from './policyDoc'
import { evaluateHardPolicy, pathForCall, planUnifiedPolicy } from './policyEvaluation'
import { WEB_SEARCH_TOOL, type WebSearchTarget } from './policyWebEval'
import { resolveToolPath } from './policyPath'
import type { DurableReviewOptions, ReviewDecision } from './review'
import type { ReviewAsk } from './reviewAsk'
import type { DurableUiGateHookBridge, GateSleep } from './uiGate'

export interface DurablePolicyOptions {
  workspacePath?: string | null
  resolveWorkspace?: (conversationId: number) => string | null
  isRemote?: boolean
  isGondolin?: boolean
  isRemoteConversation?: (conversationId: number) => boolean
  resolvePolicyContext?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean; isGondolin?: boolean }>
  canonicalizeRemotePath?: (
    conversationId: number,
    remotePath: string,
    context: Context
  ) => Promise<string | null>
  fileTools?: readonly string[]
  shellTool?: string
  durableGate?: DurableUiGateHookBridge
  ask?: ReviewAsk
  /** Confirmation timeout in ms (defaults to 10 minutes). */
  timeoutMs?: number
  /** Optional extra read-only roots allowed for `read` scope checks (e.g. discovered skill dirs). */
  allowedReadRoots?: readonly string[]
  resolveAllowedReadRoots?: (
    conversationId: number,
    rootConversationId?: number
  ) => readonly string[]
  /** User agent dir (`~/.pi/agent`) whose `skills/` and `prompts/` are read-only allowed. */
  userAgentDir?: string
  /** Fail closed on file tools if workspacePath cannot be resolved (prevents restart bypass). */
  requireWorkspaceScope?: boolean
  /** Optional static mode override (primarily for tests); otherwise uses ConversationPolicyDoc + permissionStore. */
  mode?: PermissionMode
  /** Shared main-process permission store (global defaults & rules). */
  permissionStore?: PermissionStore
  /** Unified pre-apply review options (eliminates double-prompting on soft/scope edits). */
  review?: DurableReviewOptions
  /** Gate `browser_navigate_page` durably in `beforeTool` before `acquireControl`. */
  gateBrowserNavigation?: boolean
  /** Hard-enforce `evaluateEgressHost` for `web_fetch` and `web_search` when network egress sandbox is enabled. */
  isSandboxNetworkEgressEnabled?: () => boolean
  /** Active BYOK `web_search` provider target for `local` `network_host` rule and egress checks. */
  getWebSearchTarget?: () => WebSearchTarget | null
  /** Records the approved `web_search` target so execution detects post-approval provider swaps. */
  onWebSearchApproved?: (conversationId: number, callId: string, target: WebSearchTarget) => void
  /** Syncs in-memory caches (e.g. browser originPolicy) whenever ConversationPolicyDoc is read. */
  onPolicyDocRead?: (conversationId: number, doc: ConversationPolicyState) => void
  /** Backfills root conversation lookup for legacy task-owned subagents without `rootConversationId`. */
  resolveOwnerRootId?: (conversationId: number, ctx: Context) => Promise<number | undefined>
  /** Resolves whether a subagent preset is `readonly: true` during Orchestrator plan mode. */
  resolveSubagentPresetReadonly?: (
    conversationId: number,
    presetName: string,
    read: DocumentReader,
    ctx: Context
  ) => Promise<boolean>
}

/**
 * Synchronous `ToolTask.beforeTool` policy check: blocks hard-protected paths unconditionally and
 * blocks high-risk shell commands. Soft/scope/mode confirmations run in `evaluateToolPolicy`.
 */
export function beforeToolPolicy(
  call: ToolHookCall,
  options: DurablePolicyOptions = {}
): { block: string } | undefined {
  return evaluateHardPolicy(call, options)
}

/**
 * Async `ToolTask.beforeTool` policy gate (legacy/direct test entry without `HookApi`).
 */
export async function evaluateToolPolicy(
  call: ToolHookCall,
  options: DurablePolicyOptions = {},
  signal?: AbortSignal
): Promise<{ block: string } | undefined> {
  const plan = await planUnifiedPolicy(call, {
    ...options,
    durable: Boolean(options.durableGate),
    signal,
  })
  if (plan.kind === 'allow') return undefined
  if (plan.kind === 'block') return { block: plan.reason }
  const answer = options.ask
    ? await options.ask(plan.request, signal)
    : { id: plan.request.id, cancelled: true }
  const verdict = plan.evaluate(answer)
  return verdict && 'block' in verdict ? verdict : undefined
}

async function resolveCanonicalRemote(
  call: ToolHookCall,
  options: DurablePolicyOptions,
  convId: number,
  context: Context
): Promise<string | null> {
  if (!options.isRemote || !options.canonicalizeRemotePath) return null
  const target = pathForCall(call.arguments ?? {})
  if (!target) return null
  const resolved = resolveToolPath(target, options.workspacePath, true)
  return options.canonicalizeRemotePath(convId, resolved, context).catch(() => null)
}

async function evaluateDurablePolicyHook(
  call: ToolHookCall,
  options: DurablePolicyOptions,
  api: HookApi,
  context: Context
): Promise<ReviewDecision | { sleep: GateSleep }> {
  const convId = Number(api.conversationId)
  const reviewSignalKey = `review:${call.id}`
  const policyDoc = await readConversationPolicy(api, convId, context, options.resolveOwnerRootId)
  const orchestratorConvId =
    policyDoc.rootConversationId !== undefined
      ? conversationIdOf(policyDoc.rootConversationId)
      : api.conversationId
  const [orchSnap, canonicalRemotePath, savedReviewAnswer] = await Promise.all([
    typeof api.snapshot === 'function'
      ? api.snapshot(OrchestratorDoc, orchestratorConvId, context)
      : Promise.resolve(undefined),
    resolveCanonicalRemote(call, options, convId, context),
    options.durableGate
      ? options.durableGate.readDecision(api, reviewSignalKey, context)
      : Promise.resolve(undefined),
  ])
  options.onPolicyDocRead?.(convId, policyDoc)

  const orchestratorPlanMode = isSplitOrchestrator(orchSnap) && orchSnap.phase === 'plan'
  let orchestratorSubagentReadonly: boolean | undefined
  if (orchestratorPlanMode && call.name === 'subagent') {
    const rawPreset = (call.arguments ?? {}).preset
    const presetName = typeof rawPreset === 'string' ? rawPreset.trim() : ''
    orchestratorSubagentReadonly =
      presetName.length > 0 && options.resolveSubagentPresetReadonly
        ? await options.resolveSubagentPresetReadonly(convId, presetName, api, context)
        : false
  }

  // If this exact call already has a answered pre-apply review gate, ignore skipPreApplyReview
  // so `plan.evaluate(savedReviewAnswer)` still filters rejected hunks on wakeup.
  const effectivePolicyDoc =
    savedReviewAnswer !== undefined ? { ...policyDoc, skipPreApplyReview: false } : policyDoc

  const webSearchTarget =
    call.name === WEB_SEARCH_TOOL ? (options.getWebSearchTarget?.() ?? null) : null
  const noteApprovedWebSearch = () => {
    if (call.name === WEB_SEARCH_TOOL && webSearchTarget) {
      options.onWebSearchApproved?.(convId, call.id, webSearchTarget)
    }
  }

  const plan = await planUnifiedPolicy(call, {
    ...options,
    allowedReadRoots: options.resolveAllowedReadRoots
      ? [
          ...(options.allowedReadRoots ?? []),
          ...options.resolveAllowedReadRoots(convId, policyDoc.rootConversationId),
        ]
      : options.allowedReadRoots,
    getWebSearchTarget:
      call.name === WEB_SEARCH_TOOL ? () => webSearchTarget : options.getWebSearchTarget,
    durable: Boolean(options.durableGate),
    policyDoc: effectivePolicyDoc,
    canonicalRemotePath,
    orchestratorPlanMode,
    orchestratorSubagentReadonly,
    conversationId: convId,
    signal: context.abortSignal,
    ctx: context,
  })
  if (plan.kind === 'allow') {
    noteApprovedWebSearch()
    return plan.arguments ? { arguments: plan.arguments } : undefined
  }
  if (plan.kind === 'block') return { block: plan.reason }

  if (options.durableGate) {
    const answer =
      plan.signalKey === reviewSignalKey && savedReviewAnswer !== undefined
        ? savedReviewAnswer
        : await options.durableGate.readDecision(api, plan.signalKey, context)
    if (answer !== undefined) {
      const verdict = plan.evaluate(answer)
      if (verdict === undefined) noteApprovedWebSearch()
      return verdict
    }
    return options.durableGate.park(
      {
        taskId: api.taskId,
        conversationId: api.conversationId,
        signalKey: plan.signalKey,
        request: plan.request,
        grantMeta: plan.grantMeta,
        skipPreApplyEligible: plan.skipPreApplyEligible,
      },
      context
    )
  }

  if (!options.ask) return plan.evaluate({ id: plan.request.id, cancelled: true })
  const answer = await options.ask(plan.request, context.abortSignal)
  const verdict = plan.evaluate(answer)
  if (verdict === undefined) noteApprovedWebSearch()
  return verdict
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
            isGondolin: resolved.isGondolin === true,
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
