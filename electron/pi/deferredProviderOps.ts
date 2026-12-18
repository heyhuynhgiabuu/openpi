import { clampThinkingLevel } from '@earendil-works/pi-ai'
import type { WebContents } from 'electron'
import {
  IPC,
  isDirectOrchestratorSlots,
  type OpenPiOrchestratorView,
  type SetOrchestrator,
} from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { getAgentDir } from '../services/shellEnv'
import { parseThinkingLevel } from '../session/durableAuthSync'
import { resolveOrchestratorSpecs } from '../session/durableMainModelCommands'
import { toModelInfo } from '../session/durableMainProviders'
import {
  getDeferredWorkspace,
  getDurableMainHost,
  getPendingModel,
  getPendingOrchestrator,
  getPendingThinkingLevel,
  setPendingModel,
  setPendingOrchestrator,
  setPendingThinkingLevel,
} from '../session/sessionHost'

/**
 * Deferred-workspace (pre-session) model, thinking, and Orchestrator selection helpers
 * extracted from `providerHost.ts` so both modules stay compact and focused.
 */

export interface DeferredProviderOptions {
  isWorkspaceTrusted?: (cwd: string) => boolean
}

function deferredSettingsFor(options?: DeferredProviderOptions) {
  const cwd = getDeferredWorkspace()
  const remote = cwd ? isRemoteWorkspaceKey(cwd) : false
  return createOpenPiSettingsStore({
    agentDir: getAgentDir(),
    cwd: cwd && !remote ? cwd : undefined,
    projectTrusted: cwd && !remote ? (options?.isWorkspaceTrusted?.(cwd) ?? false) : false,
  })
}

function emitEvent(sender: WebContents, event: Record<string, unknown>): void {
  if (!sender.isDestroyed()) sender.send(IPC.SESSION_EVENT, event)
}

export async function handleDeferredSetModel(
  sender: WebContents,
  input: { provider: string; modelId: string; thinkingLevel?: string }
): Promise<void> {
  const { provider, modelId, thinkingLevel } = input
  setPendingModel({ provider, modelId })
  const settings = createOpenPiSettingsStore({ agentDir: getAgentDir() })
  settings.setDefaultModel(provider, modelId)
  const runtime = await getDurableMainHost()
    ?.getModelsRuntime()
    .catch(() => null)
  const resolved = runtime?.models.getModel(provider, modelId)
  if (!resolved) return
  const modelKey = `${provider}/${modelId}`
  const requested = parseThinkingLevel(thinkingLevel)
  const candidate =
    requested ??
    parseThinkingLevel(settings.getModelThinkingLevels()[modelKey]) ??
    parseThinkingLevel(getPendingThinkingLevel() ?? undefined) ??
    parseThinkingLevel(settings.getDefaultThinkingLevel())
  const nextLevel = candidate ? clampThinkingLevel(resolved, candidate) : 'off'
  setPendingThinkingLevel(nextLevel)
  if (requested) settings.setDefaultThinkingLevel(nextLevel, modelKey)
  emitEvent(sender, { type: 'thinking_changed', level: nextLevel })
}

export async function handleDeferredSetThinking(
  sender: WebContents,
  level: string,
  options?: DeferredProviderOptions
): Promise<void> {
  const pendingOrch = getPendingOrchestrator()
  if (pendingOrch?.enabled) {
    const runtime = await getDurableMainHost()
      ?.getModelsRuntime()
      .catch(() => null)
    if (runtime) {
      const current = await resolveOrchestratorSpecs({
        runtime,
        settings: deferredSettingsFor(options),
        fallbackModel: getPendingModel(),
        cmd: pendingOrch,
      }).catch(() => null)
      if (current) {
        const clamped = clampThinkingLevel(
          current.plannerModel,
          parseThinkingLevel(level) ?? 'high'
        )
        const nextOrch: SetOrchestrator = {
          ...pendingOrch,
          planner: {
            provider: current.planner.provider,
            modelId: current.planner.modelId,
            thinkingLevel: clamped,
          },
        }
        setPendingOrchestrator(nextOrch)
        setPendingThinkingLevel(clamped)
        const plannerSlot = {
          ...current.planner,
          thinkingLevel: clamped,
          name: current.plannerModel.name,
        }
        const executorSlot = { ...current.executor, name: current.executorModel.name }
        const orchestrator: OpenPiOrchestratorView = {
          enabled: true,
          phase: 'plan',
          planner: plannerSlot,
          executor: executorSlot,
          reviewCadence: current.reviewCadence,
        }
        if (isDirectOrchestratorSlots(plannerSlot, executorSlot)) {
          orchestrator.direct = true
        }
        emitEvent(sender, { type: 'orchestrator_changed', orchestrator })
        emitEvent(sender, { type: 'thinking_changed', level: clamped })
        return
      }
    }
  }
  setPendingThinkingLevel(level)
  const pending = getPendingModel()
  const settings = createOpenPiSettingsStore({ agentDir: getAgentDir() })
  const provider = pending?.provider ?? settings.getDefaultProvider()
  const modelId = pending?.modelId ?? settings.getDefaultModel()
  const modelKey = provider && modelId ? `${provider}/${modelId}` : undefined
  settings.setDefaultThinkingLevel(level, modelKey)
}

export async function handleDeferredSetOrchestrator(
  sender: WebContents,
  parsed: SetOrchestrator,
  options?: DeferredProviderOptions
): Promise<void> {
  if (!parsed.enabled) {
    setPendingOrchestrator(null)
    emitEvent(sender, { type: 'orchestrator_changed', orchestrator: null })
    return
  }
  const host = getDurableMainHost()
  if (!host) throw new Error('Durable runtime host is not initialized')
  const runtime = await host.getModelsRuntime()
  const resolved = await resolveOrchestratorSpecs({
    runtime,
    settings: deferredSettingsFor(options),
    fallbackModel: getPendingModel(),
    cmd: parsed,
  })
  setPendingOrchestrator(parsed)
  const plannerSlot = { ...resolved.planner, name: resolved.plannerModel.name }
  const executorSlot = { ...resolved.executor, name: resolved.executorModel.name }
  const orchestrator: OpenPiOrchestratorView = {
    enabled: true,
    phase: 'plan',
    planner: plannerSlot,
    executor: executorSlot,
    reviewCadence: resolved.reviewCadence,
  }
  if (isDirectOrchestratorSlots(plannerSlot, executorSlot)) {
    orchestrator.direct = true
  }
  emitEvent(sender, { type: 'orchestrator_changed', orchestrator })
  emitEvent(sender, { type: 'model_changed', model: toModelInfo(resolved.plannerModel) })
  emitEvent(sender, { type: 'thinking_changed', level: resolved.planner.thinkingLevel })
}
