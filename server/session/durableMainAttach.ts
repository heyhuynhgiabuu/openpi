import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Api,
  type Model,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import type { SessionReady } from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import type { ActiveDurableContext } from './durableMainCommands'
import type { AttachConversationParams } from './durableMainLifecycle'
import { toModelInfo } from './durableMainProviders'
import { durableSessionPath } from './durablePath'
import { resolveParentSessionInfo } from './durableSessionQueries'
import type { SessionIndexStore } from './sessionIndex'

export type AttachModelsRuntime = Pick<OpenPiModelsRuntime, 'models' | 'chooseModel'>
export type AttachSessionIndex = Pick<SessionIndexStore, 'getSessionTitle' | 'database'>

async function resolveMissingModelFallback(
  missing: { provider: string; modelId: string },
  savedThinking: ModelThinkingLevel,
  runtime: AttachModelsRuntime,
  getAgentDir?: () => string
): Promise<{
  resolvedModel: Model<Api> | undefined
  thinkingLevel: ModelThinkingLevel
  notice: string
}> {
  const settings = getAgentDir
    ? createOpenPiSettingsStore({ agentDir: getAgentDir() })
    : {
        getDefaultProvider: () => undefined,
        getDefaultModel: () => undefined,
        getDefaultThinkingLevel: () => undefined,
      }
  const choice = await runtime.chooseModel(settings).catch(() => undefined)
  const fallbackModel = choice
    ? runtime.models.getModel(choice.provider, choice.modelId)
    : undefined
  const missingLabel = `${missing.provider}/${missing.modelId}`
  if (fallbackModel) {
    return {
      resolvedModel: fallbackModel,
      thinkingLevel: clampThinkingLevel(fallbackModel, savedThinking),
      notice: `Saved model ${missingLabel} is unavailable; using ${fallbackModel.name} (${fallbackModel.provider}/${fallbackModel.id}) when you send a message.`,
    }
  }
  return {
    resolvedModel: undefined,
    thinkingLevel: savedThinking,
    notice: `Saved model ${missingLabel} is unavailable. Sign in or select another model to continue.`,
  }
}

export async function buildAttachedConversationState(
  params: AttachConversationParams,
  harness: MultiDurableHarness,
  runtime: AttachModelsRuntime,
  sessionIndex: AttachSessionIndex,
  getAgentDir?: () => string
): Promise<{ ready: SessionReady; nextActive: ActiveDurableContext }> {
  const [agent, stats] = await Promise.all([
    harness.agentState(params.conversationId),
    harness.stats(params.conversationId),
  ])
  let resolvedModel = agent.model
    ? runtime.models.getModel(agent.model.provider, agent.model.modelId)
    : undefined
  let effectiveThinking: ModelThinkingLevel = agent.thinkingLevel
  let notice: string | null = null

  // Read-only fallback: never mutate `AgentDoc.model` on open (history browsing works signed out).
  if (agent.model && !resolvedModel) {
    const fallback = await resolveMissingModelFallback(
      agent.model,
      agent.thinkingLevel,
      runtime,
      getAgentDir
    )
    resolvedModel = fallback.resolvedModel
    effectiveThinking = fallback.thinkingLevel
    notice = fallback.notice
  }

  const model = resolvedModel ? toModelInfo(resolvedModel) : null
  const sessionFile = durableSessionPath(params.conversationId)
  const indexedTitle = sessionIndex.getSessionTitle(sessionFile)
  const sessionName =
    stats.sessionName ?? (indexedTitle && indexedTitle !== 'Untitled session' ? indexedTitle : null)
  const ownerTaskId = params.ownerTaskId ?? null
  const parentInfo =
    ownerTaskId === null
      ? await resolveParentSessionInfo(sessionIndex.database, sessionFile, params.parentSessionPath)
      : null
  const ready: SessionReady = {
    cwd: params.cwd,
    sessionFile,
    sessionId: params.sessionId,
    sessionName,
    model,
    thinkingLevel: effectiveThinking,
    runtime: 'durable',
    isSubSession: ownerTaskId !== null,
  }
  if (notice) ready.notice = notice
  if (parentInfo) {
    ready.parentSessionPath = parentInfo.parentSessionPath
    ready.parentSessionTitle = parentInfo.parentSessionTitle
    ready.parentSessionAvailable = parentInfo.parentSessionAvailable
    ready.parentSessionArchived = parentInfo.parentSessionArchived
  }
  const nextActive: ActiveDurableContext = {
    conversationId: params.conversationId,
    rootConversationId: params.rootConversationId,
    ownerTaskId,
    sessionId: params.sessionId,
    cwd: params.cwd,
    workspacePath: params.workspacePath,
    parentSessionPath: params.parentSessionPath ?? parentInfo?.parentSessionPath ?? null,
    startedAt: params.startedAt,
    sessionName,
    model,
    thinkingLevel: effectiveThinking,
    thinkingLevels: resolvedModel ? getSupportedThinkingLevels(resolvedModel) : [],
    streaming: false,
  }
  return { ready, nextActive }
}
