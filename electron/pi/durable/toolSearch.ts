import {
  AgentDoc,
  defineExtension,
  defineTool,
  type AgentState,
  type Extension,
  type Registry,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { createToolSearchTool } from '@earendil-works/pi-durable/tool-search'
import { readSettingsFlags } from '../../services/mcpConfigRead'
import { disabledCodemodeExtensionFor } from './codemodeWiring'
import {
  ENTER_PLAN_MODE_TOOL,
  EXIT_PLAN_MODE_TOOL,
  isSplitOrchestrator,
  OrchestratorDoc,
  PLAN_MODE_HIDDEN_TOOLS,
  type OrchestratorState,
} from './orchestratorDoc'

/**
 * Filtered `tool-search` extension for OpenPi:
 * - Upstream `Agent.deferred` does not subtract `AgentDoc.modelTools.remove`, and `addTools`
 *   strips loaded names back out of `modelTools.remove`.
 * - Orchestrator tools stay registered as `deferred: true` even outside split Orchestrator mode.
 * Wrapping `createToolSearchTool()` keeps both invariants intact across normal, direct, plan,
 * execute, and MCP-synced sessions.
 */

export const TOOL_SEARCH_EXTENSION_NAME = 'tool-search'

export function hasDeferredTools(registry: Registry): boolean {
  return registry
    .snapshot()
    .installed()
    .some((ext) => ext.tools?.some((tool) => tool.deferred === true) ?? false)
}

export function filterDeferredCandidates<T extends { readonly name: string }>(
  candidates: readonly T[],
  modelTools: AgentState['modelTools'],
  orch: OrchestratorState | undefined
): T[] {
  if (Array.isArray(modelTools)) return []
  const blocked = new Set<string>(modelTools?.remove ?? [])
  if (!isSplitOrchestrator(orch)) {
    blocked.add(EXIT_PLAN_MODE_TOOL)
    blocked.add(ENTER_PLAN_MODE_TOOL)
  } else if (orch.phase === 'plan') {
    blocked.add(ENTER_PLAN_MODE_TOOL)
    for (const name of PLAN_MODE_HIDDEN_TOOLS) blocked.add(name)
  } else {
    blocked.add(EXIT_PLAN_MODE_TOOL)
  }
  return candidates.filter((tool) => !blocked.has(tool.name))
}

export function createOpenPiToolSearchExtension(): Extension<ToolRegistration> {
  const base = createToolSearchTool()
  const wrapped = defineTool({
    ...base,
    async execute(args, api, context) {
      const [agentDoc, orchDoc] = await Promise.all([
        api.snapshot(AgentDoc, api.conversationId, context),
        api.snapshot(OrchestratorDoc, api.conversationId, context),
      ])
      const filteredApi: typeof api = {
        ...api,
        agent: async (agentCtx) => {
          const agent = await api.agent(agentCtx)
          return {
            ...agent,
            deferred: filterDeferredCandidates(agent.deferred, agentDoc?.modelTools, orchDoc),
          }
        },
      }
      return base.execute(args, filteredApi, context)
    },
  })
  return defineExtension({ name: TOOL_SEARCH_EXTENSION_NAME, tools: [wrapped] })
}

export interface ToolSearchSettingsOptions {
  userAgentDir?: string
  workspacePath?: string | null
  projectTrusted?: boolean
}

export function isToolSearchDisabledInSettings(options: ToolSearchSettingsOptions): boolean {
  if (!options.userAgentDir) return false
  const flags = readSettingsFlags({
    agentDir: options.userAgentDir,
    cwd: options.workspacePath ?? '',
    workspaceTrusted: options.projectTrusted === true && Boolean(options.workspacePath),
  })
  return flags.disabledBuiltins.has('tool-search')
}

export function disabledToolSearchExtensionFor(
  registry: Registry,
  options: ToolSearchSettingsOptions
): string[] {
  if (!options.workspacePath) return []
  const installed = registry
    .snapshot()
    .installed()
    .some((ext) => ext.name === TOOL_SEARCH_EXTENSION_NAME)
  if (!installed) return []
  return isToolSearchDisabledInSettings(options) ? [TOOL_SEARCH_EXTENSION_NAME] : []
}

export function disabledBuiltinExtensionsFor(
  registry: Registry,
  codemodeExtName: string | undefined,
  options: ToolSearchSettingsOptions
): string[] {
  return [
    ...disabledCodemodeExtensionFor(codemodeExtName, options),
    ...disabledToolSearchExtensionFor(registry, options),
  ]
}

export function ensureToolSearchInstalled(
  registry: Registry,
  options: ToolSearchSettingsOptions = {}
): boolean {
  if (isToolSearchDisabledInSettings(options)) return false
  if (
    registry
      .snapshot()
      .installed()
      .some((ext) => ext.name === TOOL_SEARCH_EXTENSION_NAME)
  ) {
    return false
  }
  registry.install(createOpenPiToolSearchExtension())
  return true
}
