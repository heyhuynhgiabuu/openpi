import { z } from 'zod'
import type { ActivityStatus, NotificationKind } from '../../src/lib/ipc'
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

/** Classify only transitions into a capturable state; repeated identical states do not re-capture. */
export function notificationKindForTransition(
  event: { type: string; aborted?: boolean },
  previous: TransitionStatus,
  next: TransitionStatus
): NotificationKind | null {
  if (event.type === 'agent_settled' && event.aborted === true) return 'aborted'
  if (next.status === 'unreviewed' && previous.status !== 'unreviewed') return 'finished'
  if (
    next.status === 'needs_input' &&
    (previous.status !== 'needs_input' || previous.reason !== next.reason)
  ) {
    return 'needs_input'
  }
  if (next.status === 'error' && (previous.status !== 'error' || previous.reason !== next.reason)) {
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
