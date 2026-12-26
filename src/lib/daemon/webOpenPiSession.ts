import { z } from 'zod'
import {
  abortSubmissionResultSchema,
  activitySnapshotSchema,
  conversationViewLoadOlderResultSchema,
  modelInfoSchema,
  notificationSnapshotSchema,
  sendSubagentMessageResultSchema,
  sessionHistoryPageSchema,
  sessionListItemSchema,
  sessionReadySchema,
  sessionStatsSchema,
  sessionTreeResponseSchema,
  sessionTrajectoryResponseSchema,
  stopSubagentResultSchema,
  workspaceInfoSchema,
  type AbortSubmissionRequest,
  type AppInfo,
  type NavigateSessionTreeRequest,
  type NavigateSessionTreeResult,
  type OpenSession,
  type PromptImage,
  type SendSubagentMessageRequest,
  type SessionInfo,
  type SessionListOptions,
  type SetModel,
  type SetOrchestrator,
  type StopSubagentRequest,
} from '../ipc'
import {
  appInfoRpcSchema,
  createdConversationSchema,
  EMPTY_USAGE_SUMMARY,
  joinPromptText,
  makeRequestId,
  navigateResultSchema,
  parseConversationPath,
} from './webOpenPiHelpers'
import type { WebTabState } from './webOpenPiState'
import { formatAttachedFilesPromptBlock } from '../ipc/attachments'
import { restorePendingAttachments, waitAndTakePendingAttachments } from '../pendingAttachments'
import { isRemoteWorkspaceKey } from '../workspaceLocation'
import { uploadPromptImages } from './webOpenPiUploads'

function requireActiveConversationId(state: WebTabState): number {
  if (state.activeConversationId === null) {
    throw new Error('No active session')
  }
  return state.activeConversationId
}

export function createWebSessionMethods(
  state: WebTabState,
  requestWorkspacePick: () => Promise<{ cancelled: boolean; path?: string }>
) {
  const { client } = state

  const openConversationById = async (conversationId: number, requireActive = false) => {
    const params: Record<string, unknown> = requireActive
      ? { conversationId, requireActive: true }
      : { conversationId }
    const ready = await client.rpc('sessions.openMeta', params, sessionReadySchema)
    state.setActiveSession(ready)
    return ready
  }

  const submitInput = async (
    method: 'sessions.prompt' | 'sessions.steer' | 'sessions.followUp',
    text: string,
    contextPrefix?: string,
    images?: PromptImage[]
  ): Promise<void> => {
    const conversationId = requireActiveConversationId(state)
    const pendingFiles =
      isRemoteWorkspaceKey(state.activeCwd) || isRemoteWorkspaceKey(state.activeRootCwd)
        ? []
        : await waitAndTakePendingAttachments(conversationId)
    const filesBlock = formatAttachedFilesPromptBlock(pendingFiles)
    const params: Record<string, unknown> = {
      conversationId,
      text: `${filesBlock}${joinPromptText(text, contextPrefix)}`,
      requestId: makeRequestId(),
    }
    try {
      if (images && images.length > 0) {
        if (state.activeCwd) {
          params.uploadIds = await uploadPromptImages(client, state.activeCwd, images)
        } else {
          params.images = images
        }
      }
      await client.rpc(method, params)
    } catch (err) {
      restorePendingAttachments(conversationId, pendingFiles)
      throw err
    }
  }

  const newSession = async (
    cwd?: string,
    mode?: 'local' | 'worktree',
    baseBranch?: string,
    executionBackend?: 'local' | 'gondolin'
  ): Promise<void> => {
    const targetCwd = cwd ?? state.activeRootCwd ?? state.activeCwd
    if (!targetCwd) throw new Error('Select a workspace first')
    const trimmedBranch = baseBranch?.trim()
    const extra = executionBackend ? { executionBackend } : {}
    const created =
      mode === 'worktree'
        ? await client.rpc(
            'sessions.createWorktree',
            trimmedBranch
              ? { cwd: targetCwd, baseBranch: trimmedBranch, ...extra }
              : { cwd: targetCwd, ...extra },
            createdConversationSchema
          )
        : await client.rpc(
            'sessions.create',
            { cwd: targetCwd, ...extra },
            createdConversationSchema
          )
    await openConversationById(created.conversationId)
  }

  return {
    getAppInfo: async (): Promise<AppInfo> => {
      const info = await client.rpc('app.info', {}, appInfoRpcSchema)
      return { name: info.name, version: info.version, releaseChannel: 'daemon' }
    },
    pickWorkspace: async () => {
      const picked = await requestWorkspacePick()
      if (picked.cancelled || !picked.path) return { cancelled: true }
      await newSession(picked.path)
      return { cancelled: false, path: picked.path }
    },
    prompt: (text: string, contextPrefix?: string, images?: PromptImage[]) =>
      submitInput('sessions.prompt', text, contextPrefix, images),
    steer: (text: string, contextPrefix?: string, images?: PromptImage[]) =>
      submitInput('sessions.steer', text, contextPrefix, images),
    followUp: (text: string, contextPrefix?: string, images?: PromptImage[]) =>
      submitInput('sessions.followUp', text, contextPrefix, images),
    bash: async () => {
      throw new Error('Inline shell execution is not available in Web mode')
    },
    abort: async () =>
      void (await client.rpc('sessions.abort', {
        conversationId: requireActiveConversationId(state),
      })),
    abortSubmission: (p: AbortSubmissionRequest) =>
      client.rpc(
        'sessions.abortSubmission',
        { conversationId: p.conversationId, submissionId: p.submissionId },
        abortSubmissionResultSchema
      ),
    getModels: () => client.rpc('models.list', {}, z.array(modelInfoSchema)),

    setModel: async (payload: SetModel): Promise<void> => {
      const conversationId = requireActiveConversationId(state)
      const params: Record<string, unknown> = {
        conversationId,
        provider: payload.provider,
        modelId: payload.modelId,
      }
      if (payload.thinkingLevel) params.thinkingLevel = payload.thinkingLevel
      await client.rpc('sessions.setModel', params)
    },

    setThinking: async (level: string): Promise<void> => {
      const conversationId = requireActiveConversationId(state)
      await client.rpc('sessions.setThinking', { conversationId, level })
    },

    setOrchestrator: async (payload: SetOrchestrator): Promise<void> => {
      const conversationId = requireActiveConversationId(state)
      await client.rpc('sessions.setOrchestrator', { conversationId, ...payload })
    },

    getSessionStats: () => {
      const conversationId = requireActiveConversationId(state)
      return client.rpc('sessions.stats', { conversationId }, sessionStatsSchema)
    },

    getUsageSummary: async () => EMPTY_USAGE_SUMMARY,

    getWorkspaces: () => client.rpc('workspaces.list', {}, z.array(workspaceInfoSchema)),
    getSessions: (options?: SessionListOptions) =>
      client.rpc('sessions.list', options ? { ...options } : {}, z.array(sessionListItemSchema)),

    sessionActivitySnapshot: () => client.rpc('activity.snapshot', {}, activitySnapshotSchema),
    markAllActivityViewed: async (): Promise<void> => {
      await client.rpc('activity.markAllViewed')
    },

    listNotifications: async () =>
      (await client.rpc('notifications.snapshot', {}, notificationSnapshotSchema)).items,
    notificationUnreadCount: async () =>
      (await client.rpc('notifications.snapshot', {}, notificationSnapshotSchema)).unreadCount,
    markNotificationsRead: async (ids: readonly number[]): Promise<void> => {
      await client.rpc('notifications.markRead', { ids: [...ids] })
    },
    markAllNotificationsRead: async (): Promise<void> => {
      await client.rpc('notifications.markAllRead')
    },

    getSessionMessages: (
      sessionPath: string,
      options?: { limit?: number; beforeEntryId?: string; leafId?: string }
    ) => {
      const conversationId = parseConversationPath(sessionPath)
      const params: Record<string, unknown> = { conversationId }
      if (options?.limit !== undefined) params.limit = options.limit
      if (options?.beforeEntryId !== undefined) params.beforeEntryId = options.beforeEntryId
      // Durable history pages address branches by conversationId, not leafId (matches inspectionIpc.ts).
      return client.rpc('sessions.history', params, sessionHistoryPageSchema)
    },

    navigateSessionTree: async (
      payload: NavigateSessionTreeRequest
    ): Promise<NavigateSessionTreeResult> => {
      const conversationId = parseConversationPath(payload.path)
      const res = await client.rpc(
        'sessions.navigateTree',
        { conversationId, entryId: payload.entryId },
        navigateResultSchema
      )
      if (!res.cancelled && res.activeConversationId !== conversationId) {
        await openConversationById(res.activeConversationId)
      }
      if (res.editorText === undefined) return { cancelled: res.cancelled, leafId: res.leafId }
      return { cancelled: res.cancelled, leafId: res.leafId, editorText: res.editorText }
    },

    getSessionTree: (sessionPath: string, leafId?: string) => {
      const conversationId = parseConversationPath(sessionPath)
      return client.rpc(
        'sessions.tree',
        leafId ? { conversationId, leafId } : { conversationId },
        sessionTreeResponseSchema
      )
    },
    getSessionTrajectory: (sessionPath: string, leafId?: string) => {
      const conversationId = parseConversationPath(sessionPath)
      return client.rpc(
        'sessions.trajectory',
        leafId ? { conversationId, leafId } : { conversationId },
        sessionTrajectoryResponseSchema
      )
    },
    openSession: async (payload: OpenSession): Promise<void> =>
      void (await openConversationById(parseConversationPath(payload.path))),

    resolveSubSessionPath: async () => null,
    resolveMostRecentSubSessionPath: async () => null,
    readTaskSessionHistory: async () => [],
    stopSubagent: (p: StopSubagentRequest) =>
      client.rpc('subagents.stop', { ...p }, stopSubagentResultSchema),
    sendSubagentMessage: (p: SendSubagentMessageRequest) =>
      client.rpc('subagents.sendMessage', { ...p }, sendSubagentMessageResultSchema),
    newSession,
    setSessionName: async (name: string): Promise<void> =>
      void (await client.rpc('sessions.rename', {
        conversationId: requireActiveConversationId(state),
        name,
      })),
    forkSession: async (entryId?: string): Promise<void> => {
      const conversationId = requireActiveConversationId(state)
      state.setActiveSession(
        await client.rpc(
          'sessions.fork',
          entryId ? { conversationId, entryId } : { conversationId },
          sessionReadySchema
        )
      )
    },
    compactSession: async (payload: { customInstructions?: string } = {}): Promise<void> => {
      const conversationId = requireActiveConversationId(state)
      const params = payload.customInstructions
        ? { conversationId, instructions: payload.customInstructions }
        : { conversationId }
      await client.rpc('sessions.compact', params)
    },
    reloadSession: async (): Promise<void> =>
      void (await openConversationById(requireActiveConversationId(state))),
    getSessionInfo: async (): Promise<SessionInfo | null> => null,
    copyLastAssistantText: async (): Promise<string | null> => null,
    subscribeConversationView: async (id: number) => state.openConversationStream(id),
    unsubscribeConversationView: async (id: number) => state.closeConversationStream(id),
    loadOlderConversationEntries: (
      conversationId: number,
      beforeEntryId: number,
      limit?: number
    ) => {
      const params: Record<string, unknown> = { conversationId, beforeEntryId }
      if (limit !== undefined) params.limit = limit
      return client.rpc('sessions.loadOlder', params, conversationViewLoadOlderResultSchema)
    },
    openConversationById,
  }
}
