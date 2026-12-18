import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Api,
  type Model,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import type { SetOrchestrator } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { DEFAULT_REVIEW_CADENCE } from '../pi/durable/orchestratorDoc'
import { errorText } from '../pi/durablePrompt'
import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore, type OpenPiSettingsStore } from '../services/settingsStore'
import { parseThinkingLevel } from './durableAuthSync'
import type { ActiveDurableContext, DurableMainCommandDeps } from './durableMainCommands'
import { toModelInfo } from './durableMainProviders'

/**
 * Model, thinking-level, and opt-in Orchestrator command handlers for `DurableMainHost`.
 * Extracted from `durableMainCommands.ts` to keep both modules compact and focused.
 */

const THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

function isThinkingLevel(value: string): value is ModelThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value)
}

function settingsForActive(active: ActiveDurableContext, deps: DurableMainCommandDeps) {
  const remote = isRemoteWorkspaceKey(active.cwd)
  return createOpenPiSettingsStore({
    agentDir: deps.getAgentDir(),
    cwd: remote ? undefined : active.cwd,
    projectTrusted: remote ? false : (deps.isWorkspaceTrusted?.(active.cwd) ?? false),
  })
}

export async function handleSetModelCommand(
  cmd: Extract<SidecarCommand, { type: 'set_model' }>,
  active: ActiveDurableContext,
  harness: MultiDurableHarness,
  deps: DurableMainCommandDeps
): Promise<void> {
  const runtime = await deps.getModelsRuntime()
  const model = runtime.models.getModel(cmd.provider, cmd.modelId)
  if (!model) {
    deps.log('warn', `[durable] model ${cmd.provider}/${cmd.modelId} not found`)
    return
  }
  const settings = settingsForActive(active, deps)
  const modelKey = `${cmd.provider}/${cmd.modelId}`
  const requestedThinking = parseThinkingLevel(cmd.thinkingLevel)
  const configuredForModel = parseThinkingLevel(settings.getModelThinkingLevels()[modelKey])
  const liveAgent = await harness.agentState(active.conversationId).catch(() => undefined)
  const prevThinking = liveAgent?.thinkingLevel ?? active.thinkingLevel
  const nextThinking = clampThinkingLevel(
    model,
    requestedThinking ?? configuredForModel ?? prevThinking
  )
  await harness.disableOrchestratorAndConfigure(active.conversationId, {
    model: { provider: cmd.provider, modelId: cmd.modelId },
    thinkingLevel: nextThinking,
  })
  active.model = toModelInfo(model)
  active.thinkingLevels = getSupportedThinkingLevels(model)
  active.thinkingLevel = nextThinking
  try {
    settings.setDefaultModel(cmd.provider, cmd.modelId)
    if (requestedThinking !== undefined) {
      settings.setDefaultThinkingLevel(nextThinking, modelKey)
    }
  } catch (err) {
    deps.log('warn', `[durable] failed to persist default model: ${errorText(err)}`)
  }
  deps.emitMessage({
    type: 'session_event',
    event: { type: 'model_changed', model: active.model },
  })
  if (nextThinking !== prevThinking) {
    deps.emitMessage({
      type: 'session_event',
      event: { type: 'thinking_changed', level: nextThinking },
    })
  }
  await deps.syncActiveSessionRow()
}

export async function handleSetThinkingCommand(
  cmd: Extract<SidecarCommand, { type: 'set_thinking' }>,
  active: ActiveDurableContext,
  harness: MultiDurableHarness,
  deps: DurableMainCommandDeps
): Promise<void> {
  if (!isThinkingLevel(cmd.level)) return
  const liveAgent = await harness.agentState(active.conversationId).catch(() => undefined)
  let supported = active.thinkingLevels
  if (liveAgent?.model) {
    const runtime = await deps.getModelsRuntime()
    const liveModel = runtime.models.getModel(liveAgent.model.provider, liveAgent.model.modelId)
    if (liveModel) {
      supported = getSupportedThinkingLevels(liveModel)
      active.model = toModelInfo(liveModel)
      active.thinkingLevels = supported
    }
  }
  if (supported.length > 0 && !supported.includes(cmd.level)) return
  const appliedLevel = await harness.setThinkingWithOrchestrator(active.conversationId, cmd.level)
  active.thinkingLevel = appliedLevel
  if (appliedLevel === cmd.level) {
    try {
      const modelKey = active.model ? `${active.model.provider}/${active.model.id}` : undefined
      createOpenPiSettingsStore({ agentDir: deps.getAgentDir() }).setDefaultThinkingLevel(
        appliedLevel,
        modelKey
      )
    } catch (err) {
      deps.log('warn', `[durable] failed to persist default thinking level: ${errorText(err)}`)
    }
  }
  deps.emitMessage({
    type: 'session_event',
    event: { type: 'thinking_changed', level: appliedLevel },
  })
}

export interface ResolvedOrchestratorSpecs {
  planner: { provider: string; modelId: string; thinkingLevel: ModelThinkingLevel }
  executor: { provider: string; modelId: string; thinkingLevel: ModelThinkingLevel }
  reviewCadence: number
  plannerModel: Model<Api>
  executorModel: Model<Api>
}

export async function resolveOrchestratorSpecs(params: {
  runtime: OpenPiModelsRuntime
  settings: OpenPiSettingsStore
  fallbackModel?: { provider: string; modelId: string } | null
  cmd: Pick<SetOrchestrator, 'planner' | 'executor' | 'reviewCadence'>
}): Promise<ResolvedOrchestratorSpecs> {
  const { runtime, settings, fallbackModel, cmd } = params
  const saved = settings.getOrchestratorSettings()

  let plannerModel: Model<Api> | undefined
  let plannerThinkingRaw: string | undefined
  if (cmd.planner) {
    plannerModel = runtime.models.getModel(cmd.planner.provider, cmd.planner.modelId)
    if (!plannerModel) {
      throw new Error(
        `Orchestrator planner model unavailable (${cmd.planner.provider}/${cmd.planner.modelId})`
      )
    }
    plannerThinkingRaw = cmd.planner.thinkingLevel
  } else {
    if (saved.planner) {
      plannerModel = runtime.models.getModel(saved.planner.provider, saved.planner.modelId)
      if (plannerModel) plannerThinkingRaw = saved.planner.thinkingLevel
    }
    if (!plannerModel) {
      const fallback = fallbackModel ?? (await runtime.chooseModel(settings))
      if (fallback) plannerModel = runtime.models.getModel(fallback.provider, fallback.modelId)
    }
  }
  if (!plannerModel) {
    throw new Error('No available model for Orchestrator planner')
  }

  let executorModel: Model<Api> | undefined
  let executorThinkingRaw: string | undefined
  if (cmd.executor) {
    executorModel = runtime.models.getModel(cmd.executor.provider, cmd.executor.modelId)
    if (!executorModel) {
      throw new Error(
        `Orchestrator executor model unavailable (${cmd.executor.provider}/${cmd.executor.modelId})`
      )
    }
    executorThinkingRaw = cmd.executor.thinkingLevel
  } else {
    if (saved.executor) {
      executorModel = runtime.models.getModel(saved.executor.provider, saved.executor.modelId)
      if (executorModel) executorThinkingRaw = saved.executor.thinkingLevel
    }
    if (!executorModel) {
      executorModel = plannerModel
    }
  }

  const plannerThinking = clampThinkingLevel(
    plannerModel,
    parseThinkingLevel(plannerThinkingRaw) ?? 'high'
  )
  const executorThinking = clampThinkingLevel(
    executorModel,
    parseThinkingLevel(executorThinkingRaw) ?? 'low'
  )
  const reviewCadence = cmd.reviewCadence ?? saved.reviewCadence ?? DEFAULT_REVIEW_CADENCE

  return {
    planner: {
      provider: plannerModel.provider,
      modelId: plannerModel.id,
      thinkingLevel: plannerThinking,
    },
    executor: {
      provider: executorModel.provider,
      modelId: executorModel.id,
      thinkingLevel: executorThinking,
    },
    reviewCadence,
    plannerModel,
    executorModel,
  }
}

export async function handleSetOrchestratorCommand(
  cmd: Extract<SidecarCommand, { type: 'set_orchestrator' }>,
  active: ActiveDurableContext,
  harness: MultiDurableHarness,
  deps: DurableMainCommandDeps
): Promise<SidecarMessage | void> {
  if (active.ownerTaskId !== null) {
    throw new Error('Orchestrator mode is not supported in subagent conversations')
  }
  if (!cmd.enabled) {
    await harness.setOrchestrator(active.conversationId, { enabled: false })
    await deps.syncActiveSessionRow()
    return cmd.requestId
      ? { type: 'provider_mutation_result', requestId: cmd.requestId }
      : undefined
  }

  const runtime = await deps.getModelsRuntime()
  const settings = settingsForActive(active, deps)
  const resolved = await resolveOrchestratorSpecs({
    runtime,
    settings,
    fallbackModel: active.model
      ? { provider: active.model.provider, modelId: active.model.id }
      : null,
    cmd,
  })

  const prevThinking = active.thinkingLevel
  const applied = await harness.setOrchestrator(active.conversationId, {
    enabled: true,
    planner: resolved.planner,
    executor: resolved.executor,
    reviewCadence: resolved.reviewCadence,
  })

  const appliedModel =
    (applied.model
      ? runtime.models.getModel(applied.model.provider, applied.model.modelId)
      : undefined) ?? resolved.plannerModel
  const appliedThinking = applied.thinkingLevel ?? resolved.planner.thinkingLevel
  active.model = toModelInfo(appliedModel)
  active.thinkingLevels = getSupportedThinkingLevels(appliedModel)
  active.thinkingLevel = appliedThinking
  deps.emitMessage({
    type: 'session_event',
    event: { type: 'model_changed', model: active.model },
  })
  if (appliedThinking !== prevThinking) {
    deps.emitMessage({
      type: 'session_event',
      event: { type: 'thinking_changed', level: appliedThinking },
    })
  }
  await deps.syncActiveSessionRow()
  return cmd.requestId ? { type: 'provider_mutation_result', requestId: cmd.requestId } : undefined
}
