import {
  AgentDoc,
  defineExtension,
  defineTool,
  GenerationTask,
  hook,
  hookTask,
  InboxDoc,
  LiveDoc,
  section,
  ToolTask,
  type Extension,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { obj, opt, str } from '@earendil-works/pi-schema'
import {
  applyOrchestratorPhaseInTx,
  DEFAULT_REVIEW_CADENCE,
  ENTER_PLAN_MODE_TOOL,
  EXIT_PLAN_MODE_TOOL,
  isDirectOrchestrator,
  isOrchestratorActive,
  isSplitOrchestrator,
  needsPhaseToolsSync,
  ORCHESTRATOR_EXTENSION_NAME,
  OrchestratorDoc,
} from './orchestratorDoc'
import {
  hasPendingUserSteer,
  OrchestratorCadenceTask,
  OrchestratorHandbackTask,
  OrchestratorResetTask,
  OrchestratorSyncToolsTask,
  renderExecutePrompt,
  renderPlanPrompt,
} from './orchestratorTasks'
import { ConversationPolicyDoc } from './policyDoc'

export {
  OrchestratorCadenceTask,
  OrchestratorHandbackTask,
  OrchestratorResetTask,
  OrchestratorSyncToolsTask,
}

/**
 * Opt-in first-party `coca.orchestrator` durable extension:
 * Antigravity-style single-conversation Planner ↔ Executor routing with deferred sequential
 * phase-transition tools, turn-cadence review steer, and automatic reset to plan mode.
 */

const MAX_PLAN_CHARS = 8_000

const exitPlanParams = obj({
  plan: str({
    description:
      'Complete execution plan for the Executor (files, steps, verification, and "Re-plan if:" conditions).',
    minLength: 1,
  }),
})

const enterPlanParams = obj({
  summary: str({
    description:
      'Status report of what is done, verified, failed/drifted, and what decision is needed from the Planner.',
    minLength: 1,
  }),
  reason: opt(str({ description: 'Short label for why control is returning to the Planner.' })),
})

export function createOrchestratorExtension(options?: {
  onReadOnlyPhaseChange?: (conversationId: number, readOnly: boolean) => void
}): Extension<ToolRegistration> {
  const exitPlanTool = defineTool({
    name: EXIT_PLAN_MODE_TOOL,
    description:
      '(Orchestrator mode only) Hand off the completed plan to the Executor model and exit read-only plan mode. Must be called alone without parallel tool calls.',
    parameters: exitPlanParams,
    deferred: true,
    callers: ['model'],
    executionMode: 'sequential',
    replay: 'safe',
    execute: async (args, api, context) => {
      const liveSnap = await api.snapshot(LiveDoc, api.conversationId, context)
      const currentTurns = liveSnap?.run?.turns ?? 0
      const taskKey = String(api.taskId)
      const outcome = await api.commit(async (tx) => {
        const orch = await tx.doc(OrchestratorDoc, api.conversationId)
        if (isDirectOrchestrator(orch)) {
          return {
            ok: false as const,
            error: 'Orchestrator is running directly on a single model without plan hand-off.',
          }
        }
        if (!isSplitOrchestrator(orch)) {
          return { ok: false as const, error: 'Orchestrator is not currently in plan mode.' }
        }
        if (orch.phase === 'execute' && orch.lastTransitionTaskId === taskKey) {
          return {
            ok: true as const,
            executor: `${orch.executor.provider}/${orch.executor.modelId}`,
          }
        }
        if (orch.phase !== 'plan') {
          return { ok: false as const, error: 'Orchestrator is not currently in plan mode.' }
        }
        await applyOrchestratorPhaseInTx(tx, api.conversationId, orch, 'execute', {
          executeStartedAtTurn: currentTurns,
          lastPlan: args.plan.slice(0, MAX_PLAN_CHARS),
          transitionTaskId: taskKey,
          deferModelTools: true,
        })
        return {
          ok: true as const,
          executor: `${orch.executor.provider}/${orch.executor.modelId}`,
        }
      }, context)

      if (!outcome.ok) {
        return { output: [{ type: 'text', text: outcome.error }], isError: true }
      }
      options?.onReadOnlyPhaseChange?.(Number(api.conversationId), false)
      return {
        output: [
          {
            type: 'text',
            text:
              'Plan mode is off. The Execution model is now active. Carry out the plan as written, ' +
              `verify every check, and call \`${ENTER_PLAN_MODE_TOOL}\` alone if you hit a blocker or need a design decision.\n\n` +
              `<plan>\n${args.plan}\n</plan>`,
          },
        ],
        details: { phase: 'execute', model: outcome.executor },
      }
    },
  })

  const enterPlanTool = defineTool({
    name: ENTER_PLAN_MODE_TOOL,
    description:
      '(Orchestrator mode only) Return control from the Executor to the Planner model with a status report. Must be called alone without parallel tool calls.',
    parameters: enterPlanParams,
    deferred: true,
    callers: ['model'],
    executionMode: 'sequential',
    replay: 'safe',
    execute: async (args, api, context) => {
      const taskKey = String(api.taskId)
      const outcome = await api.commit(async (tx) => {
        const orch = await tx.doc(OrchestratorDoc, api.conversationId)
        if (!isSplitOrchestrator(orch)) {
          return { ok: false as const, error: 'Orchestrator is not currently in execute mode.' }
        }
        if (orch.phase === 'plan' && orch.lastTransitionTaskId === taskKey) {
          return {
            ok: true as const,
            planner: `${orch.planner.provider}/${orch.planner.modelId}`,
          }
        }
        if (orch.phase !== 'execute') {
          return { ok: false as const, error: 'Orchestrator is not currently in execute mode.' }
        }
        await applyOrchestratorPhaseInTx(tx, api.conversationId, orch, 'plan', {
          transitionTaskId: taskKey,
          deferModelTools: true,
          pendingReview: args.reason
            ? { reason: 'enter_plan_mode', detail: args.reason }
            : { reason: 'enter_plan_mode' },
        })
        return {
          ok: true as const,
          planner: `${orch.planner.provider}/${orch.planner.modelId}`,
        }
      }, context)

      if (!outcome.ok) {
        return { output: [{ type: 'text', text: outcome.error }], isError: true }
      }
      options?.onReadOnlyPhaseChange?.(Number(api.conversationId), true)
      const header = args.reason
        ? `[plan review] Plan mode is on (${args.reason}). Planner model is now active.`
        : '[plan review] Plan mode is on. Planner model is now active.'
      return {
        output: [{ type: 'text', text: `${header}\n\nExecutor status report:\n${args.summary}` }],
        details: { phase: 'plan', model: outcome.planner },
      }
    },
  })

  const promptSection = section('coca-orchestrator', async (input, context) => {
    const [policySnap, orch] = await Promise.all([
      input.read.snapshot(ConversationPolicyDoc, input.conversationId, context),
      input.read.snapshot(OrchestratorDoc, input.conversationId, context),
    ])
    if (policySnap?.rootConversationId !== undefined || !isSplitOrchestrator(orch)) {
      return undefined
    }
    const plannerLabel = `${orch.planner.provider}/${orch.planner.modelId} (${orch.planner.thinkingLevel})`
    const executorLabel = `${orch.executor.provider}/${orch.executor.modelId} (${orch.executor.thinkingLevel})`
    const cadence = orch.reviewCadence ?? DEFAULT_REVIEW_CADENCE
    return orch.phase === 'plan'
      ? renderPlanPrompt(plannerLabel, executorLabel, cadence, orch.pendingReview)
      : renderExecutePrompt(plannerLabel, executorLabel, cadence)
  })

  const toolGuardHook = hook(ToolTask, {
    beforeTool: async (call, api, context) => {
      if (call.name !== EXIT_PLAN_MODE_TOOL && call.name !== ENTER_PLAN_MODE_TOOL) {
        return undefined
      }
      const [policySnap, orch, live] = await Promise.all([
        api.snapshot(ConversationPolicyDoc, api.conversationId, context),
        api.snapshot(OrchestratorDoc, api.conversationId, context),
        api.snapshot(LiveDoc, api.conversationId, context),
      ])
      if (policySnap?.rootConversationId !== undefined) {
        return { block: 'Orchestrator tools are not available in subagent conversations.' }
      }
      if (!isOrchestratorActive(orch)) {
        return { block: 'Orchestrator mode is not enabled on this conversation.' }
      }
      if (!isSplitOrchestrator(orch)) {
        return { block: 'Orchestrator is running directly on a single model without hand-off.' }
      }
      if (call.name === EXIT_PLAN_MODE_TOOL && orch.phase !== 'plan') {
        return { block: 'Already in execution phase; exit_plan_mode is only valid in plan mode.' }
      }
      if (call.name === ENTER_PLAN_MODE_TOOL && orch.phase !== 'execute') {
        return { block: 'Already in plan phase; enter_plan_mode is only valid in execution mode.' }
      }
      if ((live?.tools?.length ?? 0) > 1) {
        return {
          block: `Call \`${call.name}\` alone without parallel tool calls in the same turn.`,
        }
      }
      return undefined
    },
  })

  const generationHook = hook(GenerationTask, {
    afterTools: async (_assistant, _results, api, context) => {
      const [policySnap, orch, live, agent, inbox] = await Promise.all([
        api.snapshot(ConversationPolicyDoc, api.conversationId, context),
        api.snapshot(OrchestratorDoc, api.conversationId, context),
        api.snapshot(LiveDoc, api.conversationId, context),
        api.snapshot(AgentDoc, api.conversationId, context),
        api.snapshot(InboxDoc, api.conversationId, context),
      ])
      if (policySnap?.rootConversationId !== undefined || !isOrchestratorActive(orch)) {
        return undefined
      }
      const split = isSplitOrchestrator(orch)
      if (split && orch.phase === 'execute') {
        if (hasPendingUserSteer(inbox?.items)) {
          return { tasks: [hookTask(OrchestratorHandbackTask, {})] }
        }
        const elapsed = (live?.run?.turns ?? 0) - (orch.executeStartedAtTurn ?? 0)
        if (elapsed >= (orch.reviewCadence ?? DEFAULT_REVIEW_CADENCE)) {
          return { tasks: [hookTask(OrchestratorCadenceTask, { turns: elapsed })] }
        }
      }
      if (needsPhaseToolsSync(agent?.modelTools, orch.phase, split)) {
        return { tasks: [hookTask(OrchestratorSyncToolsTask, {})] }
      }
      return undefined
    },
    afterRun: async (_run, api, context) => {
      const [policySnap, orch, agent] = await Promise.all([
        api.snapshot(ConversationPolicyDoc, api.conversationId, context),
        api.snapshot(OrchestratorDoc, api.conversationId, context),
        api.snapshot(AgentDoc, api.conversationId, context),
      ])
      if (policySnap?.rootConversationId !== undefined || !isOrchestratorActive(orch)) {
        return undefined
      }
      if (orch.phase === 'execute' || orch.pendingReview !== undefined) {
        return { tasks: [hookTask(OrchestratorResetTask, {})] }
      }
      if (needsPhaseToolsSync(agent?.modelTools, 'plan', isSplitOrchestrator(orch))) {
        return { tasks: [hookTask(OrchestratorSyncToolsTask, {})] }
      }
      return undefined
    },
  })

  return defineExtension({
    name: ORCHESTRATOR_EXTENSION_NAME,
    tools: [exitPlanTool, enterPlanTool],
    sections: [promptSection],
    hooks: [toolGuardHook, generationHook],
    tasks: [
      OrchestratorCadenceTask,
      OrchestratorHandbackTask,
      OrchestratorResetTask,
      OrchestratorSyncToolsTask,
    ],
  })
}
