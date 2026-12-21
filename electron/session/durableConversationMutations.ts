import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import type { PermissionMode, SessionReady, SetOrchestrator } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { parseThinkingLevel } from './durableAuthSync'
import { BackgroundOpError } from './durableBackgroundOps'
import type { ConversationOpsDeps } from './durableConversationOps'
import {
  ensureReadableConversationOpen,
  ensureWritableConversationOpen,
} from './durableConversationOps'
import { buildAttachedConversationState } from './durableMainAttach'
import { resolveOrchestratorSpecs } from './durableMainModelCommands'
import { syncDurableBackgroundSessionRow } from './durableOpen'
import { durableSessionPath } from './durablePath'

function requireRuntimeDeps(deps: ConversationOpsDeps) {
  if (!deps.getModelsRuntime || !deps.getAgentDir) {
    throw new Error('Conversation model operations are not configured')
  }
  return { getModelsRuntime: deps.getModelsRuntime, getAgentDir: deps.getAgentDir }
}

export function createStatelessConversationMutations(deps: ConversationOpsDeps) {
  const syncRow = (conversationId: number, harness: MultiDurableHarness) =>
    syncDurableBackgroundSessionRow(
      conversationId,
      harness,
      deps.sessionIndex,
      deps.onSessionIndexChanged
    )

  return {
    async setConversationThinking(
      conversationId: number,
      level: string
    ): Promise<{ ok: true; thinkingLevel: ModelThinkingLevel }> {
      deps.assertOpen()
      const parsed = parseThinkingLevel(level)
      if (!parsed) {
        throw new BackgroundOpError(400, 'invalid_thinking_level', 'Invalid thinking level')
      }
      const { getModelsRuntime } = requireRuntimeDeps(deps)
      const [target, runtime] = await Promise.all([
        ensureWritableConversationOpen(deps, conversationId),
        getModelsRuntime(),
      ])
      const agent = await target.harness.agentState(conversationId)
      const liveModel = agent.model
        ? runtime.models.getModel(agent.model.provider, agent.model.modelId)
        : undefined
      if (liveModel && !getSupportedThinkingLevels(liveModel).includes(parsed)) {
        const clamped = clampThinkingLevel(liveModel, parsed)
        throw new BackgroundOpError(
          400,
          'invalid_thinking_level',
          `Unsupported thinking level ${parsed} (nearest: ${clamped})`
        )
      }
      const applied = await target.harness.setThinkingWithOrchestrator(conversationId, parsed)
      return { ok: true, thinkingLevel: applied }
    },

    async setConversationOrchestrator(conversationId: number, input: SetOrchestrator) {
      deps.assertOpen()
      const { getModelsRuntime, getAgentDir } = requireRuntimeDeps(deps)
      const [target, runtime] = await Promise.all([
        ensureWritableConversationOpen(deps, conversationId),
        getModelsRuntime(),
      ])
      if (!input.enabled) {
        await target.harness.setOrchestrator(conversationId, { enabled: false })
        await syncRow(conversationId, target.harness)
        return { ok: true as const }
      }
      const remote = isRemoteWorkspaceKey(target.cwd)
      const settings = createOpenPiSettingsStore({
        agentDir: getAgentDir(),
        cwd: remote ? undefined : target.cwd,
        projectTrusted: remote ? false : deps.sessionIndex.isWorkspaceTrusted(target.cwd),
      })
      const agent = await target.harness.agentState(conversationId)
      const resolved = await resolveOrchestratorSpecs({
        runtime,
        settings,
        fallbackModel: agent.model ?? null,
        cmd: input,
      })
      await target.harness.setOrchestrator(conversationId, {
        enabled: true,
        planner: resolved.planner,
        executor: resolved.executor,
        reviewCadence: resolved.reviewCadence,
      })
      await syncRow(conversationId, target.harness)
      return { ok: true as const }
    },

    async renameConversation(conversationId: number, name: string): Promise<{ ok: true }> {
      deps.assertOpen()
      const target = await ensureWritableConversationOpen(deps, conversationId)
      await target.harness.setSessionName(conversationId, name.trim())
      await syncRow(conversationId, target.harness)
      return { ok: true }
    },

    async compactConversation(conversationId: number, instructions?: string) {
      deps.assertOpen()
      const target = await ensureWritableConversationOpen(deps, conversationId)
      const outcome = await target.harness.compact(conversationId, instructions)
      if (outcome.status === 'failed') {
        throw new BackgroundOpError(400, 'compact_failed', outcome.message)
      }
      await syncRow(conversationId, target.harness)
      return { ok: true as const }
    },

    async forkConversation(conversationId: number, entryId?: string): Promise<SessionReady> {
      deps.assertOpen()
      const { getModelsRuntime, getAgentDir } = requireRuntimeDeps(deps)
      const [target, runtime] = await Promise.all([
        ensureWritableConversationOpen(deps, conversationId),
        getModelsRuntime(),
      ])
      const forkedId = await target.harness.fork(conversationId, entryId, {
        sessionId: `durable-${conversationId}`,
        cwd: target.cwd,
        startedAt: new Date().toISOString(),
      })
      const forkedPath = durableSessionPath(forkedId)
      const wsPath = deps.sessionIndex.getDurableWorkspacePath(target.sessionPath) ?? target.cwd
      const now = new Date().toISOString()
      const agent = await target.harness.agentState(forkedId).catch(() => null)
      await deps.sessionIndex.upsertDurableSession({
        path: forkedPath,
        sessionId: `durable-${forkedId}`,
        cwd: target.cwd,
        workspacePath: wsPath,
        title: deps.sessionIndex.getSessionTitle(target.sessionPath) ?? 'Untitled session',
        createdAt: now,
        updatedAt: now,
        durableConversationId: forkedId,
        rootConversationId: forkedId,
        parentSessionPath: target.sessionPath,
        lastModel: agent?.model?.modelId ?? '',
        messageCount: 0,
        firstMessage: '',
      })
      deps.onSessionIndexChanged?.()
      await deps.admitConversation?.(forkedId).catch(() => false)
      const { ready } = await buildAttachedConversationState(
        {
          conversationId: forkedId,
          rootConversationId: forkedId,
          ownerTaskId: null,
          sessionId: `durable-${forkedId}`,
          cwd: target.cwd,
          workspacePath: wsPath,
          parentSessionPath: target.sessionPath,
          startedAt: now,
        },
        target.harness,
        runtime,
        deps.sessionIndex,
        getAgentDir
      )
      return ready
    },

    async navigateConversationTree(conversationId: number, entryId: string) {
      deps.assertOpen()
      const target = await ensureWritableConversationOpen(deps, conversationId)
      const { result, activeConversationId } = await target.harness.navigate(
        conversationId,
        entryId,
        {
          sessionId: `durable-${conversationId}`,
          cwd: target.cwd,
          startedAt: new Date().toISOString(),
        }
      )
      if (activeConversationId !== conversationId) {
        await deps.sessionIndex.setDurableBranchHead(
          target.rootConversationId,
          activeConversationId
        )
        deps.onSessionIndexChanged?.()
      } else {
        await syncRow(conversationId, target.harness)
      }
      const out: {
        cancelled: boolean
        leafId: string | null
        activeConversationId: number
        editorText?: string
      } = {
        cancelled: !result.switched,
        leafId: result.leafEntryId,
        activeConversationId,
      }
      if (result.editorText !== undefined) out.editorText = result.editorText
      return out
    },

    async getConversationPermissionById(conversationId: number) {
      deps.assertOpen()
      const target = await ensureReadableConversationOpen(deps, conversationId)
      return target.harness.getConversationPermission(conversationId)
    },

    async setConversationPermissionModeById(conversationId: number, mode: PermissionMode | null) {
      deps.assertOpen()
      const target = await ensureWritableConversationOpen(deps, conversationId)
      return target.harness.setConversationPermissionMode(conversationId, mode)
    },
  }
}
