import { z } from 'zod'
import type { ActivityStatus, NotificationKind } from '../../src/lib/ipc'
import { NOTHING_TO_COMPACT } from '../pi/durable/compaction'
import { truncate } from './sessionEntryUtils'

/**
 * notificationCapture.ts — pure extraction and transition classification for
 * inbox rows. The side effect itself stays in activityTracker; these helpers
 * only narrow agent_end payloads and choose the row kind/snippet text.
 *
 * Snippet fallback policy: finished/aborted prefer the last assistant text;
 * without one they use "Run finished" / "Run aborted". needs_input and error
 * use their reason, then "Waiting for input" / "Run failed".
 */
const contentPartSchema = z
  .object({
    type: z.string().optional(),
    text: z.string().optional(),
  })
  .passthrough()

export const agentEndMessageSchema = z
  .object({
    role: z.string().optional(),
    content: z.union([z.string(), z.array(contentPartSchema)]).optional(),
  })
  .passthrough()

export type AgentEndMessage = z.infer<typeof agentEndMessageSchema>

export interface NotificationCapture {
  conversationId: number
  sessionPath: string
  kind: NotificationKind
  title: string
  reason: string | null
  snippet: string
  createdAt: string
}

interface TransitionStatus {
  status: ActivityStatus
  reason?: string
}

const firstParagraph = (text: string): string | null => {
  const paragraph = text
    .trim()
    .split(/\r?\n(?:[ \t]*\r?\n)+/, 1)[0]
    ?.trim()
  return paragraph ? paragraph : null
}

function messageText(message: AgentEndMessage): string {
  const parsed = z.string().safeParse(message.content)
  if (parsed.success) return parsed.data
  if (!Array.isArray(message.content)) return ''
  let text = ''
  for (const part of message.content) {
    if (part.type === 'text') text += part.text ?? ''
  }
  return text
}

/** The last assistant text in an agent_end replay, first paragraph, capped at 200 chars. */
export function snippetFromAgentEndMessages(
  messages: readonly AgentEndMessage[] | undefined
): string | null {
  if (!messages) return null
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'assistant') continue
    const paragraph = firstParagraph(messageText(message))
    if (paragraph) return truncate(paragraph, 200)
  }
  return null
}

interface TransitionEvent {
  type: string
  aborted?: boolean
  success?: boolean
  errorMessage?: string
  runFailure?: { reason: string; detail?: string }
}

/**
 * Error statuses produced by the current reducer. compaction_end is included
 * only for a real compaction failure; a successful compaction merely restores
 * the interrupted status and must not recapture it.
 */
function producesErrorStatus(event: TransitionEvent): boolean {
  switch (event.type) {
    case 'extension_error':
      return true
    case 'auto_retry_end':
      return event.success === false
    case 'compaction_end':
      return event.errorMessage !== undefined && event.errorMessage !== NOTHING_TO_COMPACT
    case 'agent_settled':
      return event.runFailure !== undefined
    default:
      return false
  }
}

/**
 * Classify only transitions caused by the event that newly produces a
 * capturable state; repeated identical states and compaction restores do not
 * re-capture. The reducer's only unreviewed producer is agent_settled, and its
 * only needs_input producer is ui_prompt_start.
 */
export function notificationKindForTransition(
  event: TransitionEvent,
  previous: TransitionStatus,
  next: TransitionStatus
): NotificationKind | null {
  if (event.type === 'agent_settled' && event.aborted === true) return 'aborted'
  if (
    event.type === 'agent_settled' &&
    next.status === 'unreviewed' &&
    previous.status !== 'unreviewed'
  ) {
    return 'finished'
  }
  // ui_prompt_start currently never reaches this tracker in production: the
  // global MainExtensionUiGate ask carries no conversation identity and prompt
  // events only flow through the foreground sidecar stream (#316). This
  // capture arm activates once that conversation-scoped wiring lands.
  if (
    event.type === 'ui_prompt_start' &&
    next.status === 'needs_input' &&
    (previous.status !== 'needs_input' || previous.reason !== next.reason)
  ) {
    return 'needs_input'
  }
  if (
    producesErrorStatus(event) &&
    next.status === 'error' &&
    (previous.status !== 'error' || previous.reason !== next.reason)
  ) {
    return 'error'
  }
  return null
}

export function notificationSnippet(
  kind: NotificationKind,
  runSnippet: string | undefined,
  reason: string | undefined
): string {
  if ((kind === 'finished' || kind === 'aborted') && runSnippet) return runSnippet
  switch (kind) {
    case 'finished':
      return 'Run finished'
    case 'aborted':
      return 'Run aborted'
    case 'needs_input':
      return reason ?? 'Waiting for input'
    case 'error':
      return reason ?? 'Run failed'
  }
}
