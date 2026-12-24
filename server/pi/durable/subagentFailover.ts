import type { Context } from '@earendil-works/chord/context'
import {
  configure,
  type ConversationHandle,
  type ConversationId,
  type EntryRecord,
  type SettledSubmissionRecord,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable'
import { recordForegroundRunModelUpdate } from './subagentForeground'
import type { ResolvedSubagentModelCandidate } from './subagentModels'

/**
 * Narrow runtime model failover helpers for foreground durable subagents.
 *
 * Failover only advances on clear provider/model failures (`model_error`, `no_model`, HTTP
 * 4xx/5xx, quota/429) and ONLY before any assistant output has been committed to the child
 * conversation. Tool errors, cancellations, aborts, local timeouts, and steering never fail over.
 */

export const MAX_FAILOVER_REASON_CHARS = 500

// Uses `type` (not `interface`) for `defineDoc<T extends JsonObject>` compatibility.
export type FailoverTrailEntry = {
  model: string
  reason: string
}

export type ModelFailoverReason = 'model_error' | 'no_model' | 'provider_status' | 'quota'

export interface ModelFailureSignal {
  submissionReason?: string
  message?: string
}

export interface ModelFailoverVerdict {
  fallback: boolean
  reason?: ModelFailoverReason
}

const FALLBACK_SUBMISSION_REASONS = new Set(['model_error', 'no_model'])
const NON_MODEL_SUBMISSION_REASON_RE =
  /^(?:aborted|cancelled|canceled|stale|reset|timeout|timed_out|faulted|failed|turn_limit|interrupted|nothing_to_answer)$/i
const ABORT_TEXT_RE = /\b(?:abort(?:ed)?|cancel(?:led|ed)?|interrupted)\b/i
const TIMEOUT_TEXT_RE = /\btimed?[ _-]?out\b/i
const HTTP_STATUS_RE = /\b(?:400|401|402|403|404|408|429|5\d\d)\b/
const QUOTA_TEXT_RE =
  /quota|rate[ _-]?limit|usage[ _-]?limit|too many requests|insufficient[ _-]?(?:quota|credit|balance|funds)|capacity|overloaded|billing|payment required/i
const MODEL_TEXT_RE =
  /model[ _-]?(?:error|unavailable)|not available in the model registry|no model (?:is )?(?:configured|available)/i
const MODEL_REASON_TEXT_RE = /\bmodel_error\b|\bno_model\b/i

export function formatFailoverReason(reason: string, maxChars = MAX_FAILOVER_REASON_CHARS): string {
  const flat = reason.replace(/\s+/g, ' ').trim()
  if (flat.length <= maxChars) return flat
  if (maxChars <= 1) return '…'.slice(0, maxChars)
  return `${flat.slice(0, maxChars - 1)}…`
}

export function classifyModelFailover(signal: ModelFailureSignal): ModelFailoverVerdict {
  const submissionReason = signal.submissionReason?.trim().toLowerCase()
  if (submissionReason) {
    if (FALLBACK_SUBMISSION_REASONS.has(submissionReason)) {
      return { fallback: true, reason: submissionReason as ModelFailoverReason }
    }
    if (NON_MODEL_SUBMISSION_REASON_RE.test(submissionReason)) {
      return { fallback: false }
    }
  }

  const message = signal.message?.trim() ?? ''
  if (!message) return { fallback: false }

  if (!submissionReason && MODEL_REASON_TEXT_RE.test(message)) {
    return {
      fallback: true,
      reason: /\bno_model\b/i.test(message) ? 'no_model' : 'model_error',
    }
  }

  if (ABORT_TEXT_RE.test(message)) return { fallback: false }
  const providerStatus = HTTP_STATUS_RE.test(message)
  if (!providerStatus && TIMEOUT_TEXT_RE.test(message)) return { fallback: false }
  if (providerStatus) return { fallback: true, reason: 'provider_status' }
  if (QUOTA_TEXT_RE.test(message)) return { fallback: true, reason: 'quota' }
  if (MODEL_TEXT_RE.test(message)) return { fallback: true, reason: 'no_model' }
  return { fallback: false }
}

function hasSubstantiveAssistantMessage(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== 'object') return false
  const message = candidate as { role?: unknown; content?: unknown; stopReason?: unknown }
  if (message.role !== 'assistant') return false
  const content = message.content
  if (typeof content === 'string') return content.trim().length > 0
  if (!Array.isArray(content)) return false
  for (const block of content) {
    if (typeof block === 'string') {
      if (block.trim().length > 0) return true
      continue
    }
    if (!block || typeof block !== 'object') continue
    const part = block as { type?: unknown; text?: unknown; thinking?: unknown }
    if (part.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0) {
      return true
    }
    if (
      part.type === 'thinking' &&
      typeof part.thinking === 'string' &&
      part.thinking.trim().length > 0
    ) {
      return true
    }
    if (part.type === 'toolCall') return true
  }
  return false
}

/**
 * Whether any assistant entry in the child transcript committed non-empty text, thinking, or a
 * tool call. Retrying after partial assistant output risks duplicating side effects and billing.
 */
export function assistantOutputProduced(entries: readonly EntryRecord[]): boolean {
  for (const entry of entries) {
    if (!entry.model) continue
    for (const msg of entry.model) {
      if (hasSubstantiveAssistantMessage(msg)) return true
    }
  }
  return false
}

export function fallbackSuccessNotice(model: string, trail: readonly FailoverTrailEntry[]): string {
  const lines = trail
    .map((entry, idx) => `${idx + 1}. ${entry.model}: ${formatFailoverReason(entry.reason)}`)
    .join('\n')
  return `[Subagent finished on fallback model ${model} after:\n${lines}]`
}

export async function runForegroundWithFailover(params: {
  child: ConversationHandle
  childId: ConversationId
  task: string
  candidates: readonly ResolvedSubagentModelCandidate[]
  startDetails: Record<string, string | number | null>
  api: ToolExecutionApi
  context: Context
}): Promise<{
  settled: SettledSubmissionRecord
  usedCandidate: ResolvedSubagentModelCandidate | undefined
  trail: FailoverTrailEntry[]
}> {
  const { child, childId, task, candidates, startDetails, api, context } = params
  const attempts: readonly (ResolvedSubagentModelCandidate | undefined)[] =
    candidates.length > 0 ? candidates : [undefined]
  const trail: FailoverTrailEntry[] = []
  let usedCandidate = candidates[0]

  let settled = await (
    await child.submit(
      { type: 'input', content: task, requestId: `subagent:${api.taskId}` },
      context
    )
  ).wait(context)

  for (let i = 0; i + 1 < attempts.length; i += 1) {
    if (settled.status !== 'unanswered') break
    const reason = settled.reason
    const detail = 'detail' in settled && typeof settled.detail === 'string' ? settled.detail : ''
    const verdict = classifyModelFailover({ submissionReason: reason, message: detail })
    if (!verdict.fallback) break

    const failedLabel = attempts[i]?.label ?? 'unknown'
    const nextCandidate = attempts[i + 1]
    if (!nextCandidate) break
    const nextRequestId = `subagent:${api.taskId}:fallback:${i + 1}`

    const canAdvance = await api.commit(async (tx) => {
      const alreadyAdmitted = await tx.submissionByRequest(childId, nextRequestId)
      if (alreadyAdmitted) return true
      const page = await tx.scanEntries({ conversationId: childId }, 50)
      const childOnlyEntries = page.items.filter((entry) => entry.conversationId === childId)
      if (assistantOutputProduced(childOnlyEntries)) return false
      await configure(tx, childId, {
        model: nextCandidate.ref,
        thinkingLevel: nextCandidate.thinkingLevel,
      })
      const nextTrail: FailoverTrailEntry[] = [
        ...trail,
        { model: failedLabel, reason: formatFailoverReason(detail || reason) },
      ]
      await recordForegroundRunModelUpdate(tx, api.conversationId, api.taskId, {
        model: nextCandidate.label,
        thinkingLevel: nextCandidate.thinkingLevel,
        failoverTrail: nextTrail,
      })
      return true
    }, context)

    if (!canAdvance) break
    trail.push({ model: failedLabel, reason: formatFailoverReason(detail || reason) })
    usedCandidate = nextCandidate
    await api.details(
      { ...startDetails, model: nextCandidate.label, thinkingLevel: nextCandidate.thinkingLevel },
      context
    )
    // Attempt 0 already appended UserEntry; continue avoids duplicating the user prompt.
    const nextSubmission = await child.submit(
      { type: 'continue', requestId: nextRequestId },
      context
    )
    settled = await nextSubmission.wait(context)
  }

  return { settled, usedCandidate, trail }
}
