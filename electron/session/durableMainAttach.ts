import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import type { SessionReady } from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import type { ActiveDurableContext } from './durableMainCommands'
import type { AttachConversationParams } from './durableMainLifecycle'
import { toModelInfo } from './durableMainProviders'
import { durableSessionPath } from './durablePath'
import { resolveParentSessionInfo } from './durableSessionQueries'
import type { SessionIndexStore } from './sessionIndex'

export async function buildAttachedConversationState(
  params: AttachConversationParams,
  harness: MultiDurableHarness,
  runtime: OpenPiModelsRuntime,
  sessionIndex: SessionIndexStore
): Promise<{ ready: SessionReady; nextActive: ActiveDurableContext }> {
  const [agent, stats] = await Promise.all([
    harness.agentState(params.conversationId),
    harness.stats(params.conversationId),
  ])
  const resolvedModel = agent.model
    ? runtime.models.getModel(agent.model.provider, agent.model.modelId)
    : undefined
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
    thinkingLevel: agent.thinkingLevel,
    runtime: 'durable',
    isSubSession: ownerTaskId !== null,
  }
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
    thinkingLevel: agent.thinkingLevel,
    thinkingLevels: resolvedModel ? getSupportedThinkingLevels(resolvedModel) : [],
    streaming: false,
  }
  return { ready, nextActive }
}
