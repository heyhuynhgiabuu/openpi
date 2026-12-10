/** useOpenPiSession — SolidJS reactive session hook (getter-based signals). */
import { createMemo, createSignal } from 'solid-js'
import { parseDurableConversationId } from '../lib/conversationViewAdapter'
import type { ModelInfo, SessionReady, SessionStats, WorkspaceSummaryInfo } from '../lib/ipc'
import { buildSessionPromptText } from '../lib/sessionPrompt'
import { isSubSessionPath } from '../lib/subSessionNavigation'
import type { TaskHistoryEntry } from '../lib/taskHistory'
import type { Message } from '../types/session'
import { createSessionNavigation, type ParentStackEntry } from './sessionNavigation'
import { createSessionActions } from './session/sessionActions'
import { createSessionEventHandle, type SessionPipeRefs } from './session/sessionEventPipe'
import { registerRefreshEffects, registerSessionIpc } from './session/sessionIpcWiring'
import { createTaskCardResolvers } from './session/taskCardResolvers'
import { applyGetters } from './session/getters'
import { useAgentRunMetrics } from './useAgentRunMetrics'
import { selectActiveConversationSignals, useConversationView } from './useConversationView'
import { useExtensionTrackers } from './useExtensionTrackers'

export { isSubSessionPath }

import type { AwaitingPrompt, QueueMode } from './session/sessionEventPipe'
export type { AwaitingPrompt, QueueMode } from './session/sessionEventPipe'

import { useRemoteSessionSync } from './useRemoteSessionSync'
import { useSessionHistory } from './useSessionHistory'
import { useSessionIndex } from './useSessionIndex'
import { useSubagentFileTracker } from './useSubagentFileTracker'

export { buildSessionPromptText }

export function useOpenPiSession() {
  // ── Core session state ────────────────────────────────────────────────────
  const [ready, setReady] = createSignal<SessionReady | null>(null)
  const [messages, setMessages] = createSignal<Message[]>([])
  const [isStreaming, setIsStreaming] = createSignal(false)
  const [isShellRunning, setIsShellRunning] = createSignal(false)
  const [awaitingPrompt, setAwaitingPrompt] = createSignal<AwaitingPrompt | null>(null)
  const [input, setInput] = createSignal('')
  const [models, setModels] = createSignal<ModelInfo[]>([])
  const [error, setError] = createSignal<string | null>(null)
  const [queueMode, setQueueMode] = createSignal<QueueMode>('prompt')
  const [parentStack, setParentStack] = createSignal<Array<ParentStackEntry>>([])
  const [taskHistory] = createSignal<TaskHistoryEntry[]>([])
  const isSubSession = createMemo<boolean>(
    () => isSubSessionPath(ready()?.sessionFile) || ready()?.isSubSession === true
  )
  const [currentModel, setCurrentModel] = createSignal<ModelInfo | null>(null)
  const [thinkingLevel, setThinkingLevelState] = createSignal<string>('medium')
  const sessionIndex = useSessionIndex(() => ready()?.cwd ?? null)
  const [gitBranch, setGitBranch] = createSignal<string | null>(null)
  const [workspaceSummary, setWorkspaceSummary] = createSignal<WorkspaceSummaryInfo | null>(null)
  const [gitStats, setGitStats] = createSignal<{
    added: number
    removed: number
    untracked: number
    changed: number
  } | null>(null)
  const [steeringQueue, setSteeringQueue] = createSignal<string[]>([])
  const [followUpQueue, setFollowUpQueue] = createSignal<string[]>([])
  const [sessionName, setSessionNameState] = createSignal<string | null>(null)
  const [contextPercent, setContextPercent] = createSignal<number | null>(null)
  const [sessionStats, setSessionStats] = createSignal<SessionStats | null>(null)
  const trackers = useExtensionTrackers()
  const subagentFiles = useSubagentFileTracker()
  const agentRunMetrics = useAgentRunMetrics()
  const [branchLeafId, setBranchLeafId] = createSignal<string | null>(null)
  const [treeVersion, setTreeVersion] = createSignal(0)
  const sessionHistory = useSessionHistory({ setMessages, setError, getLeafId: branchLeafId })
  const durableConversationId = createMemo<number | null>(() =>
    ready()?.runtime === 'durable' ? parseDurableConversationId(ready()?.sessionFile) : null
  )
  const conversationView = useConversationView(durableConversationId)
  const activeView = selectActiveConversationSignals(durableConversationId, conversationView, {
    messages,
    isStreaming,
    steeringQueue,
    followUpQueue,
    sessionName,
    hasMoreBefore: sessionHistory.hasMoreHistoryBefore,
    isLoadingOlder: sessionHistory.isLoadingOlderHistory,
    loadOlder: sessionHistory.loadOlderSessionMessages,
  })
  const remoteSync = useRemoteSessionSync({
    isStreaming: activeView.isStreaming,
    isReady: () => ready() !== null,
    setError,
  })

  // ── Refs — plain variables assigned via ref= callbacks ──────────────────
  const refs: SessionPipeRefs & {
    textareaEl: HTMLTextAreaElement | undefined
    bottomEl: HTMLDivElement | undefined
  } = {
    justSentPrompt: false,
    currentModelName: null,
    currentTurnStartMs: null,
    textareaEl: undefined,
    bottomEl: undefined,
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const refreshContextUsage = async () => {
    try {
      const stats = await window.openpi.getSessionStats()
      setContextPercent(stats.contextUsagePercent)
      setSessionStats(stats)
    } catch {
      /* non-fatal */
    }
  }

  const handleEvent = createSessionEventHandle({
    refs,
    isDurableViewActive: () => durableConversationId() !== null,
    onDurableExtensionError: conversationView.appendEphemeralMessage,
    refreshContextUsage,
    remoteSync,
    agentRunMetrics,
    trackers,
    setIsStreaming,
    setAwaitingPrompt,
    setQueueMode,
    setSteeringQueue,
    setFollowUpQueue,
    setSessionNameState,
    setThinkingLevelState,
    setMessages,
    setBranchLeafId,
    setTreeVersion,
  })

  const actions = createSessionActions({
    refs,
    input,
    setInput,
    ready,
    queueMode,
    isShellRunning,
    setIsShellRunning,
    currentModel,
    setCurrentModel,
    setModels,
    setError,
    setMessages,
    setThinkingLevelState,
    setSessionNameState,
    setBranchLeafId,
    refreshContextUsage,
    remoteSync,
    sessionHistory,
  })

  // ── Effects ────────────────────────────────────────────────────────────────
  const resolvers = createTaskCardResolvers({
    trackers,
    taskHistory,
  })

  registerRefreshEffects({
    ready,
    currentModel,
    setCurrentModel: (model) => setCurrentModel(model),
    setModels,
    setTextareaFocus: () => refs.textareaEl?.focus(),
    sessionIndex,
  })

  // ── IPC subscriptions (mounted once, cleaned up on unmount) ──────────────
  registerSessionIpc({
    refs,
    handleEvent,
    refreshContextUsage,
    remoteSync,
    sessionHistory,
    sessionIndex,
    trackers,
    getReady: ready,
    setReady,
    setMessages,
    setError,
    setSteeringQueue,
    setFollowUpQueue,
    setAwaitingPrompt: setAwaitingPrompt as (value: null) => void,
    setSessionNameState,
    setCurrentModel,
    setThinkingLevelState,
    setIsStreaming,
    setBranchLeafId,
    setContextPercent,
    setWorkspaceSummary,
    setGitBranch,
    setGitStats,
  })

  // ── Actions ───────────────────────────────────────────────────────────────

  const { openWorkspace, openExistingSession, openSubSession, popToParent, createNewSession } =
    createSessionNavigation({
      api: window.openpi,
      getReady: ready,
      getParentStack: parentStack,
      setParentStack,
      setError,
      sessionIndex,
    })

  // Getters are defined on the returned object (never spread a getter-bearing object).
  return applyGetters(
    {
      dismissTaskNotification: () => trackers.dismissTaskNotification(),

      resolveTaskIdForCard: resolvers.resolveTaskIdForCard,
      resolveTaskStatusForTaskId: resolvers.resolveTaskStatusForTaskId,
      clearArtifacts: () => subagentFiles.clear(),

      // Ref setters — pass as `ref={session.setBottomRef}` in JSX:
      setBottomRef: (el: HTMLDivElement) => {
        refs.bottomEl = el
      },
      // Raw signal accessors — consumers call them (session.branchLeafId()).
      branchLeafId,
      treeVersion,
      setTextareaRef: (el: HTMLTextAreaElement) => {
        refs.textareaEl = el
      },

      // Setters
      setInput,
      setError,
      setQueueMode,

      // Navigation + actions
      openWorkspace,
      openExistingSession,
      openSubSession,
      openDurableSubSession: (childConversationId: number) =>
        openSubSession(`durable://${childConversationId}`),
      stopSubagent: async (selector: { name?: string; childConversationId?: number }) => {
        const parentId = durableConversationId()
        if (parentId === null) return
        const res = await window.openpi.stopSubagent({
          parentConversationId: parentId,
          ...selector,
        })
        if (!res.stopped) setError('Subagent could not be stopped or is no longer running.')
      },
      popToParent,
      createNewSession,
      selectWorkspace: sessionIndex.selectWorkspace,
      loadOlderSessionMessages: activeView.loadOlderSessionMessages,
      ...actions,
      clearTasks: () => {
        trackers.clearAll()
      },

      // Sub-session navigation (raw accessors — consumers call them)
      parentStack,
      isSubSession,
    },
    {
      ready,
      messages: activeView.messages,
      isStreaming: activeView.isStreaming,
      awaitingPrompt,
      agentTps: agentRunMetrics.tps,
      runUsage: agentRunMetrics.usage,
      isShellRunning,
      input,
      models,
      error,
      queueMode,
      currentModel,
      workspaces: sessionIndex.workspaces,
      sessions: sessionIndex.sessions,
      selectedWorkspacePath: sessionIndex.selectedWorkspacePath,
      gitBranch,
      workspaceSummary,
      gitStats,
      steeringQueue: activeView.steeringQueue,
      followUpQueue: activeView.followUpQueue,
      remoteSessionStatus: remoteSync.remoteSessionStatus,
      remoteSessionMessages: remoteSync.remoteSessionMessages,
      remoteSessionUpdatedAt: remoteSync.remoteSessionUpdatedAt,
      localActivityAt: remoteSync.localActivityAt,
      sessionName: activeView.sessionName,
      contextPercent,
      sessionStats,
      thinkingLevel,
      hasMoreHistoryBefore: activeView.hasMoreHistoryBefore,
      isLoadingOlderHistory: activeView.isLoadingOlderHistory,
      tasks: trackers.tasks,
      subagents: activeView.subagents,
      taskNotification: trackers.taskNotification,
      artifacts: subagentFiles.artifacts,
      todoFiles: subagentFiles.todoFiles,
    }
  )
}
