/**
 * sessionActivity.ts — pure per-conversation activity reducer for the Agent
 * inbox. No Electron imports: the durable event stream's wire vocabulary
 * (electron/pi/durable/liveProjection.ts) is reduced to one status per
 * conversation; the tracker wraps this with subscriptions and pushes.
 *
 * Status priority (high → low): needs_input > error > running > compacting
 * > unreviewed > idle.
 */

import { NOTABLE_ACTIVITY_STATUSES } from '../../src/lib/ipc/activity'
import { NOTHING_TO_COMPACT } from '../pi/durable/compaction'
import { agentEndMessageSchema, type AgentEndMessage } from './notificationCapture'

export type ActivityStatus =
  | 'needs_input'
  | 'error'
  | 'running'
  | 'compacting'
  | 'unreviewed'
  | 'idle'

export interface ActivityEntry {
  conversationId: number
  sessionPath: string
  title: string
  status: ActivityStatus
  reason?: string
  /** Canonical local path or ssh:// workspace key (resolved in main from the session index). */
  workspacePath?: string
  since: number
}

/** Narrow view of the wire-event fields the reducer reads (WireEvent is
 * Record<string, unknown> upstream; only these fields affect status). */
export interface ActivityEvent {
  type: string
  error?: string
  finalError?: string
  errorMessage?: string
  success?: boolean
  aborted?: boolean
  title?: string
  /** Narrowed replay payload on agent_end; the reducer ignores it, notification capture reads it. */
  messages?: AgentEndMessage[]
  willRetry?: boolean
  /** Carried on agent_settled when the settled run ended in failure (liveProjection). */
  runFailure?: { reason: string; detail?: string }
}

export function isNotableStatus(status: ActivityStatus): boolean {
  return NOTABLE_ACTIVITY_STATUSES.has(status)
}

function withStatus(
  entry: ActivityEntry,
  status: ActivityStatus,
  now: number,
  reason?: string
): ActivityEntry {
  if (entry.status === status && entry.reason === reason) return entry
  const next: ActivityEntry = { ...entry, status, since: now }
  if (reason !== undefined) next.reason = reason
  else delete next.reason
  return next
}

/**
 * Reduce one wire event into the conversation's activity entry.
 * `isActive` is whether the conversation is the viewed/active one — a settle
 * while viewed lands on idle, otherwise unreviewed.
 */
export function reduceActivity(
  entry: ActivityEntry,
  event: ActivityEvent,
  now: number,
  isActive: boolean,
  run?: { inRun?: boolean; beforeCompaction?: { status: ActivityStatus; reason?: string } }
): ActivityEntry {
  switch (event.type) {
    case 'agent_start':
    case 'auto_retry_start':
      return withStatus(entry, 'running', now)
    case 'compaction_start':
      return withStatus(entry, 'compacting', now)
    case 'compaction_end':
      // 'Nothing to compact' is informational, not a failure.
      if (event.errorMessage !== undefined && event.errorMessage !== NOTHING_TO_COMPACT) {
        return withStatus(entry, 'error', now, event.errorMessage)
      }
      if (entry.status !== 'compacting') return entry
      // A manual compaction on an idle session is not a run — restore the
      // status (and reason) compaction interrupted rather than latching it.
      if (run?.beforeCompaction) {
        return withStatus(entry, run.beforeCompaction.status, now, run.beforeCompaction.reason)
      }
      return withStatus(entry, run?.inRun ? 'running' : 'idle', now)
    case 'auto_retry_end':
      return event.success === false
        ? withStatus(entry, 'error', now, event.finalError ?? 'Auto-retry failed')
        : withStatus(entry, 'running', now)
    case 'extension_error':
      return withStatus(entry, 'error', now, event.error ?? 'Extension error')
    case 'ui_prompt_start':
      return withStatus(entry, 'needs_input', now, event.title)
    case 'ui_prompt_end':
      return entry.status === 'needs_input' ? withStatus(entry, 'running', now) : entry
    case 'agent_settled':
      // User stop — the run was interrupted on purpose; never notable.
      if (event.aborted === true) return withStatus(entry, 'idle', now)
      if (event.runFailure) {
        return withStatus(entry, 'error', now, event.runFailure.detail ?? event.runFailure.reason)
      }
      // A failure already surfaced (extension_error / failed auto_retry_end)
      // rides in the same batch — the settle must not overwrite it.
      if (entry.status === 'error') return entry
      return withStatus(entry, isActive ? 'idle' : 'unreviewed', now)
    default:
      return entry
  }
}

/**
 * Viewing a conversation settles a pending unreviewed/error into idle. Null
 * when the entry has nothing to settle (running/needs_input/compacting are
 * live states, never cleared by viewing).
 */
export function settleViewed(entry: ActivityEntry, at: number): ActivityEntry | null {
  if (entry.status !== 'unreviewed' && entry.status !== 'error') return null
  return { ...entry, status: 'idle', since: at }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)
const isRunFailure = (v: unknown): v is { reason?: unknown; detail?: unknown } =>
  typeof v === 'object' && v !== null && 'reason' in v

/**
 * Read a raw wire event (`Record<string, unknown>` from the live projection)
 * into the fields the reducer consumes — boundary narrowing, no casts.
 */
export function toActivityEvent(raw: Record<string, unknown>): ActivityEvent {
  const event: ActivityEvent = { type: str(raw.type) ?? '' }
  const error = str(raw.error)
  const finalError = str(raw.finalError)
  const errorMessage = str(raw.errorMessage)
  const title = str(raw.title)
  const success = bool(raw.success)
  const aborted = bool(raw.aborted)
  const willRetry = bool(raw.willRetry)
  if (error !== undefined) event.error = error
  if (finalError !== undefined) event.finalError = finalError
  if (errorMessage !== undefined) event.errorMessage = errorMessage
  if (title !== undefined) event.title = title
  if (success !== undefined) event.success = success
  if (aborted !== undefined) event.aborted = aborted
  if (willRetry !== undefined) event.willRetry = willRetry
  if (Array.isArray(raw.messages)) {
    const messages: AgentEndMessage[] = []
    for (const rawMessage of raw.messages) {
      const parsed = agentEndMessageSchema.safeParse(rawMessage)
      if (parsed.success) messages.push(parsed.data)
    }
    event.messages = messages
  }
  if (isRunFailure(raw.runFailure)) {
    const reason = str(raw.runFailure.reason)
    if (reason !== undefined) {
      const detail = str(raw.runFailure.detail)
      event.runFailure = detail !== undefined ? { reason, detail } : { reason }
    }
  }
  return event
}
