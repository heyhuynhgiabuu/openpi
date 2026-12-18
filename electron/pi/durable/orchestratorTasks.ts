import { defineTask, type AfterToolsDecision } from '@earendil-works/pi-durable'
import {
  applyOrchestratorPhaseInTx,
  ENTER_PLAN_MODE_TOOL,
  EXIT_PLAN_MODE_TOOL,
  isOrchestratorActive,
  ORCHESTRATOR_REVIEW_ENTRY_KIND,
  OrchestratorDoc,
  resetOrchestratorToPlanInTx,
  updatePhaseModelTools,
} from './orchestratorDoc'

/** Durable background/hook tasks and phase prompt templates for `openpi.orchestrator`. */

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
        if (!orch.enabled || orch.phase !== 'execute') {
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
        await applyOrchestratorPhaseInTx(tx, task.conversationId, orch, 'plan')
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
          await updatePhaseModelTools(tx, task.conversationId, orch.phase, true)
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
        await resetOrchestratorToPlanInTx(tx, task.conversationId)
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

export function renderPlanPrompt(
  plannerLabel: string,
  executorLabel: string,
  cadence: number
): string {
  return [
    `Orchestrator mode is active — **Plan phase** (Planner: ${plannerLabel}; Executor: ${executorLabel}; review cadence: ${cadence} turns).`,
    '- You are the planning model. Editing tools and mutating commands are disabled in this phase.',
    '- Investigate the codebase read-only (read files, search, inspect git status/diff/log, or invoke read-only subagent presets).',
    '- For simple questions or conversational replies that need no edits, answer the user directly.',
    `- When changes are needed, write a concrete, ordered plan (exact files, edits, verification commands, and explicit "Re-plan if:" triggers) and call \`${EXIT_PLAN_MODE_TOOL}\` **alone** (no parallel tool calls in the same turn) to hand off to the Executor.`,
  ].join('\n')
}

export function renderExecutePrompt(
  plannerLabel: string,
  executorLabel: string,
  cadence: number
): string {
  return [
    `Orchestrator mode is active — **Execute phase** (Executor: ${executorLabel}; Planner: ${plannerLabel}; review cadence: ${cadence} turns).`,
    '- Carry out the Planner’s plan in order and run the specified verifications.',
    '- Answer the user directly once the plan is complete and verified.',
    `- Call \`${ENTER_PLAN_MODE_TOOL}\` **alone** (no parallel tool calls) to hand back to the Planner if a verification fails twice, a plan assumption is wrong, you need an unmade design decision, or a "Re-plan if:" condition triggers.`,
  ].join('\n')
}
