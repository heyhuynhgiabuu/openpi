import type { ToolHookCall } from '@earendil-works/pi-durable'

/**
 * Out-of-band hard-block rules for Orchestrator `plan` phase.
 * Evaluated synchronously inside `evaluateHardPolicy` BEFORE YOLO mode so mutating tools
 * and non-readonly subagents can never bypass read-only planning.
 */

const PLAN_HARD_BLOCKED_TOOLS = new Set([
  'write',
  'edit',
  'subagent_spawn',
  'subagent_message',
  'browser_click',
  'browser_fill',
  'browser_press_key',
])

const MCP_EVALUATE_SCRIPT_RE = /^mcp__([A-Za-z0-9_]+)__evaluate_script$/

export function evaluateOrchestratorPlanHardPolicy(
  call: ToolHookCall,
  orchestratorPlanMode: boolean | undefined,
  orchestratorSubagentReadonly: boolean | undefined
): { block: string } | undefined {
  if (!orchestratorPlanMode) return undefined

  if (PLAN_HARD_BLOCKED_TOOLS.has(call.name) || MCP_EVALUATE_SCRIPT_RE.test(call.name)) {
    return {
      block:
        'Blocked by Orchestrator plan mode: call `exit_plan_mode` before making edits or side effects.',
    }
  }

  if (call.name === 'subagent' && orchestratorSubagentReadonly !== true) {
    return {
      block:
        'Blocked by Orchestrator plan mode: only read-only subagent presets (`readonly: true`) may run during planning.',
    }
  }

  return undefined
}
