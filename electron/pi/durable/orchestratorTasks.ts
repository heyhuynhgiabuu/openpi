import {
  defineTask,
  InboxDoc,
  type AfterToolsDecision,
  type InboxItem,
} from '@earendil-works/pi-durable'
import {
  applyOrchestratorPhaseInTx,
  ENTER_PLAN_MODE_TOOL,
  EXIT_PLAN_MODE_TOOL,
  isOrchestratorActive,
  isSplitOrchestrator,
  ORCHESTRATOR_REVIEW_ENTRY_KIND,
  OrchestratorDoc,
  resetOrchestratorToPlanInTx,
  updatePhaseModelTools,
  type OrchestratorPendingReview,
} from './orchestratorDoc'

/** Durable background/hook tasks and phase prompt templates for `openpi.orchestrator`. */

export function hasPendingUserSteer(items: readonly InboxItem[] | undefined): boolean {
  return (items ?? []).some(
    (item) => item.mode === 'steer' && item.entry?.kind !== ORCHESTRATOR_REVIEW_ENTRY_KIND
  )
}

function formatCadenceReviewPrompt(turns: number): string {
  return (
    `[plan review] ${turns} execution turns have elapsed since plan handoff. ` +
    'Plan mode is now active on the Planner model. Review the progress so far against the plan: ' +
    'either hand an updated remaining plan back via `exit_plan_mode`, or respond directly to the user if the task is complete or blocked.'
  )
}

function isConversationIdleError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'ConversationIdle' || error.message.includes('ConversationIdle')
}

export const OrchestratorCadenceTask = defineTask<
  { turns: number },
  { phase: 'run' },
  AfterToolsDecision
>({
  name: 'openpi.orchestrator.cadence',
  version: 1,
  initial: () => ({ phase: 'run' }),
  phases: {
    run: async (task, runtime, context) => {
      const conv = await runtime.conversation(task.conversationId, context)
      await runtime.commit(async (tx) => {
        const orch = await tx.doc(OrchestratorDoc, task.conversationId)
        if (!isSplitOrchestrator(orch) || orch.phase !== 'execute') {
          if (isOrchestratorActive(orch)) {
            await updatePhaseModelTools(
              tx,
              task.conversationId,
              orch.phase,
              isSplitOrchestrator(orch)
            )
          }
          return {
            status: 'terminal' as const,
            outcome: { status: 'completed' as const, result: {} },
          }
        }
        // Admit steer BEFORE any table write inside `tx` to respect pi-durable's ReadAfterWrite rule.
        if (conv) {
          try {
            await conv.admit(tx, {
              type: 'input',
              content: formatCadenceReviewPrompt(task.input.turns),
              whenBusy: 'steer',
              requestId: `orch-cadence:${task.id}`,
              entry: {
                kind: ORCHESTRATOR_REVIEW_ENTRY_KIND,
                data: { reason: 'cadence', turns: task.input.turns },
              },
            })
          } catch (error) {
            if (!isConversationIdleError(error)) throw error
          }
        }
        await applyOrchestratorPhaseInTx(tx, task.conversationId, orch, 'plan', {
          pendingReview: { reason: 'cadence', turns: task.input.turns },
        })
        return {
          status: 'terminal' as const,
          outcome: { status: 'completed' as const, result: {} },
        }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
  },
})

export const OrchestratorHandbackTask = defineTask<
  Record<string, never>,
  { phase: 'run' },
  AfterToolsDecision
>({
  name: 'openpi.orchestrator.handback',
  version: 1,
  initial: () => ({ phase: 'run' }),
  phases: {
    run: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const [orch, inbox] = await Promise.all([
          tx.doc(OrchestratorDoc, task.conversationId),
          tx.doc(InboxDoc, task.conversationId),
        ])
        if (
          !isSplitOrchestrator(orch) ||
          orch.phase !== 'execute' ||
          !hasPendingUserSteer(inbox.items)
        ) {
          if (isOrchestratorActive(orch)) {
            await updatePhaseModelTools(
              tx,
              task.conversationId,
              orch.phase,
              isSplitOrchestrator(orch)
            )
          }
          return {
            status: 'terminal' as const,
            outcome: { status: 'completed' as const, result: {} },
          }
        }
        await applyOrchestratorPhaseInTx(tx, task.conversationId, orch, 'plan', {
          pendingReview: { reason: 'user_steer' },
        })
        return {
          status: 'terminal' as const,
          outcome: { status: 'completed' as const, result: {} },
        }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
  },
})

export const OrchestratorSyncToolsTask = defineTask<
  Record<string, never>,
  { phase: 'run' },
  AfterToolsDecision
>({
  name: 'openpi.orchestrator.sync_tools',
  version: 1,
  initial: () => ({ phase: 'run' }),
  phases: {
    run: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const orch = await tx.doc(OrchestratorDoc, task.conversationId)
        if (isOrchestratorActive(orch)) {
          await updatePhaseModelTools(
            tx,
            task.conversationId,
            orch.phase,
            isSplitOrchestrator(orch)
          )
        }
        return {
          status: 'terminal' as const,
          outcome: { status: 'completed' as const, result: {} },
        }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
  },
})

export const OrchestratorResetTask = defineTask<Record<string, never>, { phase: 'run' }, null>({
  name: 'openpi.orchestrator.reset',
  version: 1,
  initial: () => ({ phase: 'run' }),
  phases: {
    run: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        if (!(await resetOrchestratorToPlanInTx(tx, task.conversationId))) {
          const orch = await tx.doc(OrchestratorDoc, task.conversationId)
          if (isOrchestratorActive(orch)) {
            await updatePhaseModelTools(tx, task.conversationId, 'plan', isSplitOrchestrator(orch))
          }
        }
        return {
          status: 'terminal' as const,
          outcome: { status: 'completed' as const, result: null },
        }
      }, context)
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context)
  },
})

function formatPendingReviewLine(pendingReview: OrchestratorPendingReview): string {
  if (pendingReview.reason === 'user_steer') {
    return (
      '- **[plan review] User message arrived during execution:** Compare what the Executor has done so far ' +
      'against the plan and the user’s new message. Inspect read-only only what you need, then either call ' +
      `\`${EXIT_PLAN_MODE_TOOL}\` with the updated/remaining plan or respond directly if the task is already complete or only needs an answer.`
    )
  }
  if (pendingReview.reason === 'cadence') {
    return (
      `- **[plan review] ${pendingReview.turns} execution turns elapsed:** Compare what the Executor has done so far ` +
      'against the plan. Inspect read-only only what you need, then either call ' +
      `\`${EXIT_PLAN_MODE_TOOL}\` with the remaining/updated plan or respond directly if complete or blocked.`
    )
  }
  const detail = pendingReview.detail ? ` (${pendingReview.detail})` : ''
  return (
    `- **[plan review] Executor handed back control${detail}:** Inspect the Executor’s report against the plan, ` +
    'resolve the blocker or design decision read-only, then either call ' +
    `\`${EXIT_PLAN_MODE_TOOL}\` with the repaired/remaining plan or respond directly if complete or blocked.`
  )
}

export function renderPlanPrompt(
  plannerLabel: string,
  executorLabel: string,
  cadence: number,
  pendingReview?: OrchestratorPendingReview
): string {
  const lines = [
    `Orchestrator mode is active — **Plan phase** (Planner: ${plannerLabel}; Executor: ${executorLabel}; review cadence: ${cadence} turns).`,
    '- You are the planning model. Editing tools and mutating commands are disabled in this phase.',
    '- Match planning depth to the request: answer questions, reviews, or explanations directly without calling `exit_plan_mode`; for small follow-ups whose steps are already settled, skip deep exploration and call `exit_plan_mode` immediately with a concise 1–2 sentence plan.',
    '- For complex changes, investigate read-only (read files, search, inspect git status/diff/log, or invoke read-only subagent presets), resolve ambiguities (call `ask_question` when genuine product or design trade-offs require user choice), and write a concrete, ordered plan (exact files, edits, verification commands, and explicit "Re-plan if:" triggers).',
    `- Call \`${EXIT_PLAN_MODE_TOOL}\` **alone** (no parallel tool calls in the same turn) to hand off automatically to the Executor within the same response without pausing for approval (only pause with a written plan if the user explicitly asked to review/approve first).`,
  ]
  if (pendingReview) lines.push(formatPendingReviewLine(pendingReview))
  return lines.join('\n')
}

export function renderExecutePrompt(
  plannerLabel: string,
  executorLabel: string,
  cadence: number
): string {
  return [
    `Orchestrator mode is active — **Execute phase** (Executor: ${executorLabel}; Planner: ${plannerLabel}; review cadence: ${cadence} turns).`,
    '- Carry out the Planner’s plan in order: search, edit files, build, test, and run the specified verifications.',
    '- Answer the user directly once the plan is complete and verified.',
    `- Call \`${ENTER_PLAN_MODE_TOOL}\` **alone** (no parallel tool calls) to hand back to the Planner if a verification step fails twice, an interface or file behaves differently from plan assumptions, you hit an unsettled design choice, a "Re-plan if:" trigger fires, or a new user message redirects the task mid-execution.`,
    '- In `enter_plan_mode` `summary`, concisely state what is done and verified, the exact error or observation, what remains, and what decision is needed.',
  ].join('\n')
}
