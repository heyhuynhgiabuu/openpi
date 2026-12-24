/** Session actions: prompt send, shell, model/thinking, compaction, fork/navigate, info. */
import { flush } from 'solid-js'
import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import {
  hasPendingAttachmentsForSession,
  waitForSessionUploads,
} from '../../lib/pendingAttachments'
import type {
  BashExecutionResult,
  ModelInfo,
  OpenPiOrchestratorView,
  PromptImage,
  SetOrchestrator,
} from '../../lib/ipc'
import { buildSessionPromptPayload } from '../../lib/sessionPrompt'
import { taskCancelCommand } from '../../lib/taskToolHelpers'
import type { Message } from '../../types/session'
import type { useRemoteSessionSync } from '../useRemoteSessionSync'
import type { useSessionHistory } from '../useSessionHistory'
import type { QueueMode } from '../useOpenPiSession'
import type { SessionPipeRefs } from './sessionEventPipe'

export interface SessionActionDeps {
  refs: SessionPipeRefs
  input: () => string
  setInput: (value: string) => void
  ready: () => { sessionFile: string | null; runtime?: 'sdk' | 'durable' } | null
  queueMode: () => QueueMode
  isShellRunning: () => boolean
  setIsShellRunning: (value: boolean) => void
  currentModel: () => ModelInfo | null
  setCurrentModel: (value: ModelInfo | null) => void
  setModels: (value: ModelInfo[]) => void
  setError: (value: string | null) => void
  setMessages: (update: (previous: Message[]) => Message[]) => void
  setThinkingLevelState: (value: string) => void
  setPendingOrchestrator?: (value: OpenPiOrchestratorView | null) => void
  setSessionNameState: (value: string | null) => void
  setBranchLeafId: (value: string | null) => void
  refreshContextUsage: () => Promise<void>
  remoteSync: Pick<ReturnType<typeof useRemoteSessionSync>, 'markLocalActivity'>
  sessionHistory: Pick<ReturnType<typeof useSessionHistory>, 'loadInitialMessages'>
}

type SendChannel = (text: string, contextPrefix?: string, images?: PromptImage[]) => Promise<void>

export function createSessionActions(deps: SessionActionDeps) {
  const { refs } = deps

  const send = async (contextPrefix?: string, images?: PromptImage[]) => {
    const promptPayload = buildSessionPromptPayload(deps.input(), contextPrefix)
    const r = deps.ready()
    if (!r) return
    if (r.runtime === 'durable') {
      await waitForSessionUploads(r.sessionFile)
      if (deps.ready()?.sessionFile !== r.sessionFile) return
    }
    const hasImages = (images?.length ?? 0) > 0
    if (!promptPayload.text && !hasImages && !hasPendingAttachmentsForSession(r.sessionFile)) return

    deps.setInput('')
    if (refs.textareaEl) refs.textareaEl.style.height = 'auto'
    deps.remoteSync.markLocalActivity()
    // Images go as a third arg only when present — existing callers/tests assert two.
    const submit = (fn: SendChannel) =>
      hasImages
        ? fn(promptPayload.text, promptPayload.contextPrefix, images)
        : fn(promptPayload.text, promptPayload.contextPrefix)
    try {
      if (deps.queueMode() === 'steer') await submit(window.openpi.steer)
      else if (deps.queueMode() === 'followup') await submit(window.openpi.followUp)
      else {
        refs.justSentPrompt = true
        try {
          await submit(window.openpi.prompt)
        } catch (err) {
          refs.justSentPrompt = false
          throw err
        }
      }
    } catch (err) {
      deps.setError(err instanceof Error ? err.message : String(err))
    }
  }

  const updateShellMessage = (id: string, result: BashExecutionResult | null, error?: string) => {
    deps.setMessages((previous) =>
      previous.map((message) => {
        if (message.id !== id || message.role === 'system' || message.role === 'extension')
          return message
        const card = message.toolCards[0]
        if (!card) return message
        return {
          ...message,
          toolCards: [
            {
              ...card,
              output: error ?? result?.output ?? '',
              isError: !!error || (result?.exitCode ?? 0) !== 0,
              streaming: false,
            },
          ],
        }
      })
    )
  }

  const sendShell = async () => {
    const command = deps.input().trim()
    const r = deps.ready()
    if (!command || !r || deps.isShellRunning()) return

    const durable = r.runtime === 'durable'
    const id = `bash-${Date.now()}`
    deps.setInput('')
    if (refs.textareaEl) refs.textareaEl.style.height = 'auto'
    deps.setIsShellRunning(true)
    if (!durable) {
      deps.setMessages((previous) => [
        ...previous,
        {
          id,
          role: 'assistant',
          text: '',
          toolCards: [
            {
              toolCallId: id,
              toolName: 'bash',
              args: { command },
              output: '',
              isError: false,
              streaming: true,
            },
          ],
        },
      ])
    }

    try {
      const result = await window.openpi.bash(command)
      if (!durable) updateShellMessage(id, result)
      void deps.refreshContextUsage()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      deps.setError(message)
      if (!durable) updateShellMessage(id, null, message)
    } finally {
      deps.setIsShellRunning(false)
    }
  }

  const selectModel = async (model: ModelInfo, thinkingLevel?: string) => {
    deps.setPendingOrchestrator?.(null)
    deps.setCurrentModel(model)
    refs.currentModelName = model.name
    if (thinkingLevel) {
      deps.setThinkingLevelState(thinkingLevel)
      await window.openpi.setModel({ provider: model.provider, modelId: model.id, thinkingLevel })
      return
    }
    await window.openpi.setModel({ provider: model.provider, modelId: model.id })
  }

  const refreshModels = () => {
    window.openpi
      .getModels()
      .then((availableModels) => {
        deps.setModels(availableModels)
        if (!deps.currentModel() && availableModels.length > 0) {
          const first = availableModels[0]
          deps.setCurrentModel(first)
          refs.currentModelName = first.name
          void window.openpi
            .setModel({ provider: first.provider, modelId: first.id })
            .catch(() => undefined)
        }
      })
      .catch(() => {})
  }

  const selectThinkingLevel = async (level: string) => {
    deps.setThinkingLevelState(level)
    await window.openpi.setThinking(level)
  }

  const runSafe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn()
    } catch (err) {
      deps.setError(err instanceof Error ? err.message : String(err))
      return fallback
    }
  }

  const setOrchestrator = async (payload: SetOrchestrator) => {
    if (typeof window.openpi.setOrchestrator !== 'function') {
      deps.setError('Orchestrator requires restarting Coca to load the updated server runtime.')
      return
    }
    await runSafe(() => window.openpi.setOrchestrator(payload), undefined)
  }

  const setSessionName = async (name: string) => {
    await runSafe(async () => {
      await window.openpi.setSessionName(name)
      deps.setSessionNameState(name)
    }, undefined)
  }

  const forkFromMessage = (messageId?: string) =>
    runSafe(() => window.openpi.forkSession(messageId), undefined)

  /**
   * Continue the session from an earlier entry (Pi's tree navigation). Stays in
   * the same session file, unlike forkFromMessage which starts a new one.
   * Throws so the caller can surface the reason where the action was taken.
   */
  const navigateTree = async (entryId: string) => {
    const sessionFile = deps.ready()?.sessionFile
    if (!sessionFile) throw new Error('No open session to navigate.')
    const result = await window.openpi.navigateSessionTree({ path: sessionFile, entryId })
    if (result.cancelled) return
    deps.setBranchLeafId(result.leafId)
    // Pi hands back the target user message so it can be edited and resent.
    if (result.editorText !== undefined) deps.setInput(result.editorText)
    // Flush Solid 2's microtask-batched write so loadInitialMessages reads the new branchLeafId.
    flush()
    // Durable sessions receive the navigated branch via OpenPiConversationView patches.
    if (deps.ready()?.runtime !== 'durable') {
      deps.sessionHistory.loadInitialMessages(sessionFile, 'replace')
    }
  }

  /**
   * Cancels one pi-task subagent. Control lives in pi-task's `/task cancel`
   * command, and it only closes a live tmux/HerdR pane — SDK-backed runs answer
   * that cancellation is unsupported. The command is only sent when Pi reports
   * it, because an unknown slash text would go to the model as a prompt.
   */
  const cancelTask = async (taskId: string) => {
    if (taskId.startsWith('durable-subagent:')) {
      const parentId = parseDurableConversationId(deps.ready()?.sessionFile)
      if (parentId === null) throw new Error('No active durable parent session.')
      if (taskId.startsWith('durable-subagent:name:')) {
        const res = await window.openpi.stopSubagent({
          parentConversationId: parentId,
          name: taskId.slice('durable-subagent:name:'.length),
        })
        if (!res.stopped) throw new Error('Subagent is no longer running.')
        return
      }
      if (taskId.startsWith('durable-subagent:id:')) {
        const res = await window.openpi.stopSubagent({
          parentConversationId: parentId,
          childConversationId: Number(taskId.slice('durable-subagent:id:'.length)),
        })
        if (!res.stopped) throw new Error('Subagent is no longer running.')
        return
      }
    }
    const commands = await window.openpi.listSlashCommands()
    const text = taskCancelCommand(taskId, commands)
    if (!text) {
      throw new Error('The pi-task extension is not installed, so this task cannot be cancelled.')
    }
    await window.openpi.prompt(text)
  }

  const compactSession = (customInstructions?: string) =>
    runSafe(
      () => window.openpi.compactSession(customInstructions ? { customInstructions } : {}),
      undefined
    )

  const reloadSession = () => runSafe(() => window.openpi.reloadSession(), undefined)

  const copyLastAssistantText = (): Promise<string | null> =>
    runSafe(() => window.openpi.copyLastAssistantText(), null)

  const getSessionInfo = (): Promise<unknown | null> =>
    runSafe(() => window.openpi.getSessionInfo(), null)

  return {
    send,
    sendShell,
    selectModel,
    refreshModels,
    selectThinkingLevel,
    setOrchestrator,
    setSessionName,
    forkFromMessage,
    navigateTree,
    cancelTask,
    compactSession,
    reloadSession,
    copyLastAssistantText,
    getSessionInfo,
  }
}
