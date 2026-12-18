import type { AssistantMessage, Message, ToolResultMessage } from '@earendil-works/pi-ai'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { CompactionEntry } from '@earendil-works/pi-durable'
import { createCompactionProjector } from './liveCompaction'
import {
  hasQueuedCompactionWrite,
  inboxItemText,
  inboxSignature,
  isUserQueuedItem,
  makeDeltaEvent,
  parseInboxItems,
  parseLiveState,
  type ParsedLiveState,
  textPartsOf,
  toolCallIdsOf,
} from './liveDocs'
import { createRunSettleState, projectRunEnd, projectRunFailureDiagnostic } from './liveSettle'
import { createToolSlotTracker, type WireEvent } from './liveTools'
import { ORCHESTRATOR_REVIEW_ENTRY_KIND } from './orchestratorDoc'

export type { WireEvent }

export interface LiveProjectionOptions {
  /** Fallback text of a queued submission by id when inbox content is non-text. */
  queuedText?: (submissionId: number) => string | undefined
  /** True once if the run that just ended was aborted by the user; reading it clears it. */
  consumeAborted?: () => boolean
}

/**
 * State-driven projection from pi-durable 1.8 `ConversationView` snapshots into the
 * renderer's `session_event` stream. Replaces the removed `watchEvents()` translator.
 */
export function createLiveProjection(options: LiveProjectionOptions = {}) {
  const tools = createToolSlotTracker()
  const compactions = createCompactionProjector()
  const settle = createRunSettleState()
  let initialized = false
  let turnOpen = false
  let turnAssistant: AssistantMessage | undefined
  let expectedTools = new Set<string>()
  let turnResults: ToolResultMessage[] = []
  let streamingStarted = false
  let activeGenAttempt: number | undefined
  let emittedText = ''
  let emittedThinking = ''
  let lastInboxSig = ''
  let inboxPending = 0
  let activeRetryKey: string | undefined
  let activeRetryAttempt = 0
  let lastRunFailureTaskId: number | undefined

  const resetStreamState = (): void => {
    streamingStarted = false
    activeGenAttempt = undefined
    emittedText = ''
    emittedThinking = ''
  }

  const resetTurnState = (out: WireEvent[]): void => {
    if (turnAssistant) {
      out.push({ type: 'turn_end', message: turnAssistant, toolResults: turnResults })
    }
    turnOpen = false
    turnAssistant = undefined
    expectedTools = new Set()
    turnResults = []
    resetStreamState()
  }

  const emitDeltas = (
    message: AssistantMessage | Record<string, unknown>,
    content: unknown,
    out: WireEvent[]
  ): void => {
    const { text, textIndex, thinking, thinkingIndex } = textPartsOf(content)
    if (thinking.length > emittedThinking.length && thinking.startsWith(emittedThinking)) {
      const delta = thinking.slice(emittedThinking.length)
      emittedThinking = thinking
      out.push(makeDeltaEvent('thinking_delta', message, thinkingIndex, delta))
    }
    if (text.length > emittedText.length && text.startsWith(emittedText)) {
      const delta = text.slice(emittedText.length)
      emittedText = text
      out.push(makeDeltaEvent('text_delta', message, textIndex, delta))
    }
  }

  const projectEntry = (entry: EntryRecord, out: WireEvent[]): void => {
    out.push({ type: 'entry_appended', entry })
    if (CompactionEntry.is(entry)) {
      compactions.onEntry(entry, out)
      return
    }
    const message = entry.model?.[0]
    if (!message) return

    if (entry.kind === ORCHESTRATOR_REVIEW_ENTRY_KIND) return

    if (message.role === 'user') {
      if (turnAssistant) resetTurnState(out)
      settle.runMessages.push(message)
      out.push({ type: 'message_start', message })
      out.push({ type: 'message_end', message })
      return
    }

    if (message.role === 'assistant') {
      if (turnAssistant) resetTurnState(out)
      if (!turnOpen) {
        turnOpen = true
        out.push({ type: 'turn_start' })
      }
      if (!streamingStarted) {
        streamingStarted = true
        out.push({ type: 'message_start', message })
      }
      emitDeltas(message, message.content, out)
      out.push({ type: 'message_end', message })
      settle.runMessages.push(message)
      turnAssistant = message
      turnResults = []
      const callIds = toolCallIdsOf(message)
      if (callIds.length === 0) {
        resetTurnState(out)
      } else {
        expectedTools = new Set(callIds)
        resetStreamState()
      }
      return
    }

    if (message.role === 'toolResult') {
      out.push(...tools.finishFromResult(message, settle.runMessages))
      settle.runMessages.push(message)
      turnResults.push(message)
      expectedTools.delete(message.toolCallId)
      if (turnAssistant && expectedTools.size === 0) {
        resetTurnState(out)
      }
    }
  }

  return function project(
    docs: Readonly<Record<string, unknown>>,
    newEntries: readonly EntryRecord[],
    seedEntries: readonly EntryRecord[] = []
  ): WireEvent[] {
    const out: WireEvent[] = []
    const live = parseLiveState(docs)
    const inbox = parseInboxItems(docs)
    const queuedItems = inbox.filter(isUserQueuedItem)
    inboxPending = queuedItems.length
    const nextInboxSig = inboxSignature(inbox)

    if (!initialized) {
      initialized = true
      lastInboxSig = nextInboxSig
      lastRunFailureTaskId = live.runFailure?.taskId
      compactions.seed(live.compactions)
      if (live.run !== undefined) {
        settle.activeRunTaskId = live.run.taskId
        // Seed committed messages so tool args lookup works for calls started before attach.
        settle.runMessages = seedEntries.flatMap((entry) =>
          entry.model?.[0] ? [entry.model[0]] : []
        )
        options.consumeAborted?.()
        out.push({ type: 'agent_start' })
      }
      return out
    }

    // 1. Run start or back-to-back queued run transition.
    const nextRunTaskId = live.run?.taskId
    if (nextRunTaskId !== undefined && nextRunTaskId !== settle.activeRunTaskId) {
      if (settle.activeRunTaskId !== undefined) {
        resetTurnState(out)
        out.push({ type: 'agent_end', messages: settle.runMessages, willRetry: false })
        tools.reset()
      }
      settle.activeRunTaskId = nextRunTaskId
      settle.pendingSettle = false
      settle.runMessages = []
      options.consumeAborted?.()
      out.push({ type: 'agent_start' })
    }

    // 2. Newly committed transcript entries.
    for (const entry of newEntries) projectEntry(entry, out)

    // 3. Live generation partial text/thinking + retry backoff.
    const gen = live.generation
    if (gen?.message) {
      if (activeGenAttempt !== undefined && activeGenAttempt !== gen.attempt) {
        resetStreamState()
      }
      activeGenAttempt = gen.attempt
      if (!turnOpen) {
        turnOpen = true
        out.push({ type: 'turn_start' })
      }
      if (!streamingStarted) {
        streamingStarted = true
        emittedText = ''
        emittedThinking = ''
        out.push({ type: 'message_start', message: gen.message })
      }
      emitDeltas(gen.message, gen.message.content, out)
    } else if (streamingStarted) {
      resetStreamState()
    }

    const newRunFailure =
      live.runFailure && live.runFailure.taskId !== lastRunFailureTaskId
        ? live.runFailure
        : undefined
    if (newRunFailure) lastRunFailureTaskId = newRunFailure.taskId

    if (gen?.retry) {
      const key = `${gen.attempt}:${gen.retry.at}:${gen.retry.error}`
      if (key !== activeRetryKey) {
        activeRetryKey = key
        activeRetryAttempt = gen.attempt
        out.push({
          type: 'auto_retry_start',
          attempt: gen.attempt,
          maxAttempts: gen.attempt,
          delayMs: Math.max(0, gen.retry.at - Date.now()),
          errorMessage: gen.retry.error,
        })
      }
    } else if (activeRetryKey !== undefined) {
      activeRetryKey = undefined
      if (newRunFailure) {
        out.push({
          type: 'auto_retry_end',
          success: false,
          attempt: activeRetryAttempt,
          finalError: newRunFailure.detail ?? newRunFailure.reason,
        })
      } else {
        out.push({ type: 'auto_retry_end', success: true, attempt: activeRetryAttempt })
      }
    }

    // 4. Live tool slots (model-issued and nested).
    out.push(...tools.syncModelSlots(live.tools, settle.runMessages))
    out.push(...tools.syncNestedSlots(live.nestedTools))

    // 5. Compaction lifecycle (including non-blocking writes queued in InboxDoc).
    compactions.sync(live, hasQueuedCompactionWrite(inbox), out)

    // 6. Queue updates.
    if (nextInboxSig !== lastInboxSig) {
      lastInboxSig = nextInboxSig
      out.push({
        type: 'queue_update',
        steering: queuedItems
          .filter((item) => item.mode === 'steer')
          .map((item) => inboxItemText(item, options.queuedText)),
        followUp: queuedItems
          .filter((item) => item.mode === 'followUp')
          .map((item) => inboxItemText(item, options.queuedText)),
      })
    }

    // 7. Run failure diagnostics & run end / settle.
    projectRunFailureDiagnostic(newRunFailure, out)
    projectRunEnd(
      settle,
      live,
      inboxPending,
      options.consumeAborted,
      (events) => {
        resetTurnState(events)
        tools.reset()
      },
      out
    )

    return out
  }
}
