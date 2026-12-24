import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { ModelInfo, PromptImage, SessionReady, SlashCommandItem } from '../../src/lib/ipc'
import { isWorktree } from '../git/worktree'
import { prepareActivePromptInput } from '../pi/durable/inputImages'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { formatQueuedTexts } from '../pi/durable/queueText'
import { statsMessage } from '../pi/durableInfo'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { BackgroundOpError } from './durableBackgroundOps'
import { createStatelessConversationMutations } from './durableConversationMutations'
import { buildAttachedConversationState } from './durableMainAttach'
import { toModelInfo } from './durableMainProviders'
import {
  ensureAuthorizedConversationOpen,
  resolveDurableSessionCwd,
  syncDurableBackgroundSessionRow,
} from './durableOpen'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'
import { getSessionWorktree } from './worktreeStore'

export interface ConversationOpsDeps {
  getHarness: () => Promise<MultiDurableHarness>
  getModelsRuntime?: () => Promise<OpenPiModelsRuntime>
  getAgentDir?: () => string
  sessionIndex: SessionIndexStore
  authorizeSubagent?: (
    conversationId: number
  ) => Promise<{ rootConversationId: number; ownerTaskId: number; cwd: string } | null>
  admitConversation?: (conversationId: number) => Promise<boolean>
  onSessionIndexChanged?: () => void
  assertOpen: () => void
}

export interface OpenedConversationTarget {
  readonly harness: MultiDurableHarness
  readonly cwd: string
  readonly rootConversationId: number
  readonly ownerTaskId: number | null
  readonly sessionPath: string
}

export async function ensureReadableConversationOpen(
  deps: ConversationOpsDeps,
  conversationId: number
): Promise<OpenedConversationTarget> {
  const harness = await deps.getHarness()
  const sessionPath = durableSessionPath(conversationId)
  if (deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) {
    const rootId = deps.sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
    const cwd = await resolveDurableSessionCwd(deps.sessionIndex, conversationId, rootId)
    if (!cwd) throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
    const branchConversationIds = await deps.sessionIndex.listDurableBranchIds(rootId)
    await harness.openConversation({ conversationId, cwd, branchConversationIds })
    return { harness, cwd, rootConversationId: rootId, ownerTaskId: null, sessionPath }
  }
  const subagent = await deps.authorizeSubagent?.(conversationId).catch(() => null)
  if (!subagent) throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
  await harness.openConversation({ conversationId, cwd: subagent.cwd })
  return {
    harness,
    cwd: subagent.cwd,
    rootConversationId: subagent.rootConversationId,
    ownerTaskId: subagent.ownerTaskId,
    sessionPath,
  }
}

export async function ensureWritableConversationOpen(
  deps: ConversationOpsDeps,
  conversationId: number
): Promise<OpenedConversationTarget> {
  const sessionPath = durableSessionPath(conversationId)
  if (
    !deps.sessionIndex.isAuthorizedDurableSession(sessionPath) ||
    deps.sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
  ) {
    throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
  }
  const harness = await deps.getHarness()
  const ok = await ensureAuthorizedConversationOpen(conversationId, harness, deps.sessionIndex)
  if (!ok) throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
  const rootId = deps.sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
  const cwd = await resolveDurableSessionCwd(deps.sessionIndex, conversationId, rootId)
  if (!cwd) throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
  return { harness, cwd, rootConversationId: rootId, ownerTaskId: null, sessionPath }
}

function requireRuntimeDeps(deps: ConversationOpsDeps) {
  if (!deps.getModelsRuntime || !deps.getAgentDir) {
    throw new Error('Conversation model operations are not configured')
  }
  return { getModelsRuntime: deps.getModelsRuntime, getAgentDir: deps.getAgentDir }
}

async function resolveConversationModelInfo(
  harness: MultiDurableHarness,
  runtime: OpenPiModelsRuntime,
  conversationId: number
): Promise<{ model: ModelInfo | null; thinkingLevel: ModelThinkingLevel }> {
  const agent = await harness.agentState(conversationId)
  const resolved = agent.model
    ? runtime.models.getModel(agent.model.provider, agent.model.modelId)
    : undefined
  return { model: resolved ? toModelInfo(resolved) : null, thinkingLevel: agent.thinkingLevel }
}

export function createStatelessConversationOps(deps: ConversationOpsDeps) {
  const syncRow = (conversationId: number, harness: MultiDurableHarness) =>
    syncDurableBackgroundSessionRow(
      conversationId,
      harness,
      deps.sessionIndex,
      deps.onSessionIndexChanged
    )
  const mutations = createStatelessConversationMutations(deps)

  return {
    ...mutations,
    async openConversationMeta(conversationId: number): Promise<SessionReady> {
      deps.assertOpen()
      const { getModelsRuntime, getAgentDir } = requireRuntimeDeps(deps)
      const [target, runtime] = await Promise.all([
        ensureReadableConversationOpen(deps, conversationId),
        getModelsRuntime(),
      ])
      const { ready } = await buildAttachedConversationState(
        {
          conversationId,
          rootConversationId: target.rootConversationId,
          ownerTaskId: target.ownerTaskId,
          sessionId: `durable-${conversationId}`,
          cwd: target.cwd,
          workspacePath:
            deps.sessionIndex.getDurableWorkspacePath(target.sessionPath) ?? target.cwd,
          startedAt: new Date().toISOString(),
        },
        target.harness,
        runtime,
        deps.sessionIndex,
        getAgentDir
      )
      const rootPath = durableSessionPath(target.rootConversationId)
      const wt =
        (await getSessionWorktree(deps.sessionIndex.database, target.sessionPath)) ??
        (rootPath !== target.sessionPath
          ? await getSessionWorktree(deps.sessionIndex.database, rootPath)
          : null)
      return wt && isWorktree(wt.worktreePath)
        ? { ...ready, rootCwd: wt.rootCwd, worktreeBranch: wt.branchName }
        : ready
    },

    async submitConversationWithOptions(
      conversationId: number,
      mode: 'prompt' | 'steer' | 'follow_up',
      text: string,
      requestId: string,
      images?: PromptImage[]
    ): Promise<{ ok: true }> {
      deps.assertOpen()
      const target = await ensureWritableConversationOpen(deps, conversationId)
      await deps.admitConversation?.(conversationId).catch(() => false)
      let content: string | Parameters<MultiDurableHarness['submitPrompt']>[1] = text
      if (images && images.length > 0) {
        const { getModelsRuntime } = requireRuntimeDeps(deps)
        const runtime = await getModelsRuntime()
        const info = await resolveConversationModelInfo(target.harness, runtime, conversationId)
        const prepared = await prepareActivePromptInput({ model: info.model }, text, images, {
          harness: target.harness,
          getModelsRuntime,
        })
        if (prepared.type === 'error') {
          throw new BackgroundOpError(400, 'invalid_prompt_images', prepared.message)
        }
        content = prepared.content
      }
      if (mode === 'prompt') {
        const { settled } = await target.harness.submitPrompt(conversationId, content, requestId)
        void settled.then(() => syncRow(conversationId, target.harness)).catch(() => undefined)
        return { ok: true }
      }
      const queueMode = mode === 'steer' ? 'steer' : 'followUp'
      const queuedTexts = formatQueuedTexts(text, images?.length ?? 0)
      const queued = await target.harness.queue(
        conversationId,
        content,
        queueMode,
        queuedTexts,
        requestId
      )
      void queued.settled.then(() => syncRow(conversationId, target.harness)).catch(() => undefined)
      return { ok: true }
    },

    async getConversationStats(conversationId: number) {
      deps.assertOpen()
      const { getModelsRuntime } = requireRuntimeDeps(deps)
      const [target, runtime] = await Promise.all([
        ensureReadableConversationOpen(deps, conversationId),
        getModelsRuntime(),
      ])
      const [info, stats] = await Promise.all([
        resolveConversationModelInfo(target.harness, runtime, conversationId),
        target.harness.stats(conversationId),
      ])
      return statsMessage(
        'rpc',
        {
          model: info.model,
          identity: { sessionId: `durable-${conversationId}`, sessionFile: target.sessionPath },
          streaming: false,
          sessionName: stats.sessionName ?? deps.sessionIndex.getSessionTitle(target.sessionPath),
          thinkingLevel: info.thinkingLevel,
        },
        stats
      ).stats
    },

    async listSlashCommands(cwd?: string): Promise<SlashCommandItem[]> {
      deps.assertOpen()
      const harness = await deps.getHarness()
      const promptCmds = await harness.promptCommands(cwd)
      return promptCmds.map((cmd) => {
        const item: SlashCommandItem = {
          name: cmd.name,
          description: cmd.description,
          source: 'prompt',
        }
        if (cmd.argHint) item.argHint = cmd.argHint
        return item
      })
    },
  }
}
