import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import type { PermissionMode, SessionReady, SetOrchestrator } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { isLinkedWorktreeOf } from '../git/worktree'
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
import { durableSessionTitle } from './durableTitle'
import { truncate } from './sessionEntryUtils'
import { getSessionWorktree, upsertSessionWorktree } from './worktreeStore'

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
      let resolved: Awaited<ReturnType<typeof resolveOrchestratorSpecs>>
      try {
        resolved = await resolveOrchestratorSpecs({
          runtime,
          settings,
          fallbackModel: agent.model ?? null,
          cmd: input,
        })
      } catch {
        throw new BackgroundOpError(
          400,
          'invalid_orchestrator',
          'Invalid orchestrator configuration'
        )
      }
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
      const parentWt = await getSessionWorktree(deps.sessionIndex.database, target.sessionPath)
      const validWt =
        parentWt && isLinkedWorktreeOf(parentWt.worktreePath, parentWt.rootCwd) ? parentWt : null
      const wsPath =
        validWt?.rootCwd ??
        deps.sessionIndex.getDurableWorkspacePath(target.sessionPath) ??
        target.cwd
      if (validWt) {
        await upsertSessionWorktree(deps.sessionIndex.database, {
          sessionPath: forkedPath,
          rootCwd: validWt.rootCwd,
          worktreePath: validWt.worktreePath,
          branchName: validWt.branchName,
          createdAt: Date.now(),
        })
      }
      const now = new Date().toISOString()
      const [agent, stats] = await Promise.all([
        target.harness.agentState(forkedId).catch(() => null),
        target.harness.stats(forkedId).catch(() => null),
      ])
      await deps.sessionIndex.upsertDurableSession({
        path: forkedPath,
        sessionId: `durable-${forkedId}`,
        cwd: target.cwd,
        workspacePath: wsPath,
        title: durableSessionTitle({
          sessionName: stats?.sessionName ?? null,
          activeName: null,
          storedTitle: deps.sessionIndex.getSessionTitle(target.sessionPath),
          firstUserText: stats?.firstUserText ?? null,
        }),
        createdAt: now,
        updatedAt: now,
        durableConversationId: forkedId,
        rootConversationId: forkedId,
        parentSessionPath: target.sessionPath,
        lastModel: agent?.model?.modelId ?? '',
        messageCount: stats?.messageCount ?? 0,
        firstMessage: stats?.firstUserText ? truncate(stats.firstUserText, 140) : '',
      })
      if (validWt) await deps.sessionIndex.refreshWorktreeRoots()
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
      return validWt
        ? { ...ready, rootCwd: validWt.rootCwd, worktreeBranch: validWt.branchName }
        : ready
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
        const nextPath = durableSessionPath(activeConversationId)
        const wsPath = deps.sessionIndex.getDurableWorkspacePath(target.sessionPath) ?? target.cwd
        const now = new Date().toISOString()
        const [agent, stats, parentRow] = await Promise.all([
          target.harness.agentState(activeConversationId).catch(() => null),
          target.harness.stats(activeConversationId).catch(() => null),
          deps.sessionIndex.database.get<{ parent_session_path: string | null }>(
            'select parent_session_path from sessions where path = ?',
            target.sessionPath
          ),
        ])
        await deps.sessionIndex.upsertDurableSession({
          path: nextPath,
          sessionId: `durable-${activeConversationId}`,
          cwd: target.cwd,
          workspacePath: wsPath,
          title: durableSessionTitle({
            sessionName: stats?.sessionName ?? null,
            activeName: null,
            storedTitle: deps.sessionIndex.getSessionTitle(target.sessionPath),
            firstUserText: stats?.firstUserText ?? null,
          }),
          createdAt: now,
          updatedAt: now,
          durableConversationId: activeConversationId,
          rootConversationId: target.rootConversationId,
          parentSessionPath: parentRow?.parent_session_path ?? null,
          lastModel: agent?.model?.modelId ?? '',
          messageCount: stats?.messageCount ?? 0,
          firstMessage: stats?.firstUserText ? truncate(stats.firstUserText, 140) : '',
        })
        await deps.admitConversation?.(activeConversationId).catch(() => false)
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
