/** useOpenPiSession — SolidJS reactive session hook (getter-based signals). */
import type { GitStats } from '../lib/gitStats'
import { createMemo, createSignal } from 'solid-js'
import { parseDurableConversationId } from '../lib/conversationViewAdapter'
import type { ModelInfo, SessionReady, SessionStats, WorkspaceSummaryInfo } from '../lib/ipc'
import { buildSessionPromptText } from '../lib/sessionPrompt'
import { isSubSessionPath } from '../lib/subSessionNavigation'
import type { TaskHistoryEntry } from '../lib/taskHistory'
import type { Message } from '../types/session'
import { createSessionNavigation, type ParentStackEntry } from './sessionNavigation'
import { createComposerFocusController } from './session/composerFocus'
import { createSessionActions } from './session/sessionActions'
import { createQueueActions } from './session/queueActions'
import { createSubagentActions } from './session/subagentActions'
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
import { useTodoFiles } from './useTodoFiles'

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
  const [gitStats, setGitStats] = createSignal<GitStats | null>(null)
  const [steeringQueue, setSteeringQueue] = createSignal<string[]>([])
  const [followUpQueue, setFollowUpQueue] = createSignal<string[]>([])
  const [sessionName, setSessionNameState] = createSignal<string | null>(null)
  const [contextPercent, setContextPercent] = createSignal<number | null>(null)
  const [sessionStats, setSessionStats] = createSignal<SessionStats | null>(null)
  const trackers = useExtensionTrackers()
  const todoFileState = useTodoFiles()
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

  const composerFocus = createComposerFocusController(
    () => refs.textareaEl,
    (el) => void (refs.textareaEl = el)
  )

  registerRefreshEffects({
    ready,
    currentModel,
    setCurrentModel: (model) => setCurrentModel(model),
    setModels,
    setTextareaFocus: composerFocus.focusComposer,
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

  const {
    openWorkspace,
    openExistingSession,
    openSubSession,
    popToParent,
    createNewSession,
    newSessionTarget,
  } = createSessionNavigation({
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

      setBottomRef: (el: HTMLDivElement) => void (refs.bottomEl = el),
      branchLeafId,
      treeVersion,
      setTextareaRef: composerFocus.setTextareaRef,
      focusComposer: composerFocus.focusComposer,
      setInput,
      setError,
      setQueueMode,
      openWorkspace,
      openExistingSession,
      openSubSession,
      openDurableSubSession: (childConversationId: number) =>
        openSubSession(`durable://${childConversationId}`),
      ...createSubagentActions(durableConversationId, setError),
      ...createQueueActions({
        durableConversationId,
        isStreaming: activeView.isStreaming,
        input,
        setInput,
        setQueueMode,
        getTextareaEl: () => refs.textareaEl,
        setError,
      }),
      popToParent,
      createNewSession,
      newSessionTarget,
      selectWorkspace: sessionIndex.selectWorkspace,
      loadOlderSessionMessages: activeView.loadOlderSessionMessages,
      ...actions,
      clearTasks: () => trackers.clearAll(),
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
      sessionsLoaded: sessionIndex.sessionsLoaded,
      loadedWorkspacePath: sessionIndex.loadedWorkspacePath,
      selectedWorkspacePath: sessionIndex.selectedWorkspacePath,
      gitBranch,
      workspaceSummary,
      gitStats,
      steeringQueue: activeView.steeringQueue,
      followUpQueue: activeView.followUpQueue,
      queuedItems: activeView.queuedItems,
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
      todoFiles: todoFileState.todoFiles,
    }
  )
}
