import type { JsonObject, ToolHookCall } from '@earendil-works/pi-durable'
import type { ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import type { PermissionMode } from '../../../src/lib/permissionTypes'
import { hardenReadOnlyBashCommand } from './orchestratorBashGuard'
import type { ReviewDecision } from './reviewVerdict'

/**
 * Out-of-band hard-block and confirmation rules for Orchestrator `plan` phase.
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

const MCP_EVALUATE_SCRIPT_RE = /^mcp__([A-Za-z0-9_-]+)__evaluate_script$/
const PREVIEW_MAX = 2048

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

export function planOrchestratorMcpGate<T>(
  toolName: string,
  server: string,
  mcpTool: string,
  makeConfirm: (title: string, message: string, denyBlock: string) => T
): T {
  return makeConfirm(
    `Allow MCP tool ${toolName} during Plan mode?`,
    `Server: ${server}\nTool: ${mcpTool}`,
    `Blocked by Orchestrator plan mode: MCP tool ${toolName} denied`
  )
}

type MutableJsonValue = JsonObject[string]

function toMutableJsonValue(value: unknown): MutableJsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (Array.isArray(value)) return value.map(toMutableJsonValue)
  if (typeof value === 'object') return toMutableJsonObject(value as Record<string, unknown>)
  return null
}

function toMutableJsonObject(record: Readonly<Record<string, unknown>> | undefined): JsonObject {
  const out: JsonObject = {}
  if (!record) return out
  for (const [k, v] of Object.entries(record)) {
    if (v !== undefined) out[k] = toMutableJsonValue(v)
  }
  return out
}

export function planOrchestratorBashGate<
  T extends { evaluate: (answer: ExtensionUiResponse) => ReviewDecision },
>(
  command: string,
  rawArgs: ToolHookCall['arguments'] | undefined,
  mode: PermissionMode,
  makeConfirm: (title: string, message: string, denyBlock: string) => T
): { kind: 'allow'; arguments?: JsonObject } | T {
  const hardened = hardenReadOnlyBashCommand(command)
  if (hardened === null) {
    return makeConfirm(
      'Allow shell command during Plan mode?',
      command.slice(0, PREVIEW_MAX),
      'Blocked by Orchestrator plan mode: shell command denied'
    )
  }
  const approvedArgs =
    hardened !== command ? { ...toMutableJsonObject(rawArgs), command: hardened } : undefined
  if (mode === 'strict') {
    const gate = makeConfirm(
      'Allow shell command?',
      command.slice(0, PREVIEW_MAX),
      'Blocked by desktop policy: shell command denied'
    )
    if (!approvedArgs) return gate
    return {
      ...gate,
      evaluate: (answer) => {
        const verdict = gate.evaluate(answer)
        return verdict === undefined ? { arguments: approvedArgs } : verdict
      },
    }
  }
  return approvedArgs ? { kind: 'allow', arguments: approvedArgs } : { kind: 'allow' }
}
