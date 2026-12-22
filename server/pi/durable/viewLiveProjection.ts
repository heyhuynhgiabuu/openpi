import type { JsonObject } from '@earendil-works/pi-durable'
import { z } from 'zod'
import type {
  OpenPiCompactionStatus,
  OpenPiLiveState,
  OpenPiNestedToolSlot,
  OpenPiQueuedItem,
  OpenPiToolSlot,
} from '../../../src/lib/ipc/conversationView'
import { redact } from '../../services/secretRedact'
import { authExpiredProvider } from './authFailure'
import { ORCHESTRATOR_REVIEW_ENTRY_KIND } from './orchestratorDoc'
import { stripInjectedContextPrefix } from './queueText'
import { extractTextContent } from './viewEntryProjection'
export { projectSubagents } from './viewSubagentProjection'

/**
 * Pure projection of pi-durable `LiveDoc`, `InboxDoc`, and `TaskGraph` into OpenPi-owned
 * live/queue/subagent state. Zero `electron` or legacy SDK imports.
 */

const recordSchema = z.record(z.string(), z.unknown())

const inboxItemSchema = z
  .object({
    id: z.number(),
    mode: z.enum(['steer', 'followUp', 'write']),
    content: z.unknown().optional(),
    entry: z.object({ kind: z.string().optional() }).passthrough().optional(),
  })
  .passthrough()

const inboxDocSchema = z
  .object({
    items: z.array(inboxItemSchema).optional(),
  })
  .passthrough()

const toolSlotSchema = z
  .object({
    callId: z.string(),
    name: z.string(),
    status: z.enum(['pending', 'running', 'sleeping', 'waiting', 'done']),
    taskId: z.number().optional(),
    output: z.string().optional(),
    droppedBytes: z.number().optional(),
    droppedLines: z.number().optional(),
    entry: z.number().optional(),
    unoffered: z.boolean().optional(),
    details: z.unknown().optional(),
  })
  .passthrough()

const nestedSlotSchema = z
  .object({
    callId: z.string(),
    parentCallId: z.string(),
    parentTaskId: z.number(),
    taskId: z.number(),
    name: z.string(),
    status: z.enum(['pending', 'running', 'sleeping', 'waiting', 'done']),
    arguments: recordSchema.default({}),
    output: z.string().optional(),
    summary: z
      .object({
        isError: z.boolean(),
        durationMs: z.number().optional(),
        error: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

const retrySchema = z.object({ at: z.number(), error: z.string() }).passthrough()

const compactionStatusSchema = z
  .object({
    taskId: z.number(),
    trigger: z.enum(['manual', 'threshold', 'overflow']),
    blocking: z.boolean(),
    attempt: z.number(),
    retry: retrySchema.optional(),
  })
  .passthrough()

const compactionFailureSchema = z
  .object({
    taskId: z.number(),
    trigger: z.enum(['manual', 'threshold', 'overflow']),
    error: z.string(),
  })
  .passthrough()

const runFailureSchema = z
  .object({
    reason: z.string(),
    detail: z.string().optional(),
  })
  .passthrough()

const generationSchema = z
  .object({
    attempt: z.number(),
    message: z.unknown().optional(),
    retry: retrySchema.optional(),
  })
  .passthrough()

const runSchema = z.object({ taskId: z.number() }).passthrough()

export function projectLiveDoc(docs: Readonly<Record<string, JsonObject>>): {
  live: OpenPiLiveState
  hasActiveRun: boolean
  hasActiveCompaction: boolean
} {
  const raw = recordSchema.safeParse(docs['pi.live'])
  if (!raw.success) {
    return {
      live: { tools: [], nestedTools: [], compactions: [] },
      hasActiveRun: false,
      hasActiveCompaction: false,
    }
  }
  const d = raw.data
  const parsedRun = runSchema.safeParse(d.run)
  const parsedGen = generationSchema.safeParse(d.generation)
  const parsedTools = z.array(toolSlotSchema).safeParse(d.tools)
  const parsedNested = z.array(nestedSlotSchema).safeParse(d.nestedTools)
  const parsedCompactions = z.array(compactionStatusSchema).safeParse(d.compactions)
  const parsedCompactionFailure = compactionFailureSchema.safeParse(d.compactionFailure)
  const parsedRunFailure = runFailureSchema.safeParse(d.runFailure)

  const tools: OpenPiToolSlot[] = (parsedTools.success ? parsedTools.data : []).map((t) => {
    const slot: OpenPiToolSlot = { callId: t.callId, name: t.name, status: t.status }
    if (t.taskId !== undefined) slot.taskId = t.taskId
    if (t.output !== undefined) slot.output = t.output
    if (t.droppedBytes !== undefined) slot.droppedBytes = t.droppedBytes
    if (t.droppedLines !== undefined) slot.droppedLines = t.droppedLines
    if (t.entry !== undefined) slot.entryId = t.entry
    if (t.unoffered) slot.unoffered = true
    if (t.details !== undefined) slot.details = t.details
    return slot
  })

  const nestedTools: OpenPiNestedToolSlot[] = (parsedNested.success ? parsedNested.data : []).map(
    (n) => {
      const slot: OpenPiNestedToolSlot = {
        callId: n.callId,
        parentCallId: n.parentCallId,
        parentTaskId: n.parentTaskId,
        taskId: n.taskId,
        name: n.name,
        status: n.status,
        arguments: n.arguments,
      }
      if (n.output !== undefined) slot.output = n.output
      if (n.summary) {
        const summary: NonNullable<OpenPiNestedToolSlot['summary']> = {
          isError: n.summary.isError,
        }
        if (n.summary.durationMs !== undefined) summary.durationMs = n.summary.durationMs
        if (n.summary.error !== undefined) summary.error = n.summary.error
        slot.summary = summary
      }
      return slot
    }
  )

  const compactions: OpenPiCompactionStatus[] = (
    parsedCompactions.success ? parsedCompactions.data : []
  ).map((c) => {
    const item: OpenPiCompactionStatus = {
      taskId: c.taskId,
      trigger: c.trigger,
      blocking: c.blocking,
      attempt: c.attempt,
    }
    if (c.retry) item.retry = { at: c.retry.at, error: c.retry.error }
    return item
  })

  const live: OpenPiLiveState = { tools, nestedTools, compactions }
  if (parsedGen.success && parsedGen.data.message !== undefined) {
    live.streamingMessage = parsedGen.data.message
  }
  if (parsedCompactionFailure.success) {
    live.compactionFailure = {
      taskId: parsedCompactionFailure.data.taskId,
      trigger: parsedCompactionFailure.data.trigger,
      error: parsedCompactionFailure.data.error,
    }
  }
  if (parsedRunFailure.success) {
    const failure: NonNullable<OpenPiLiveState['runFailure']> = {
      reason: parsedRunFailure.data.reason,
    }
    const provider = authExpiredProvider(parsedRunFailure.data.reason, parsedRunFailure.data.detail)
    if (provider) {
      failure.authProvider = provider
      // The error body can echo credential material — scrub before render.
      if (parsedRunFailure.data.detail !== undefined) {
        failure.detail = redact(parsedRunFailure.data.detail)
      }
    } else if (parsedRunFailure.data.detail !== undefined) {
      failure.detail = parsedRunFailure.data.detail
    }
    live.runFailure = failure
  }
  if (parsedGen.success && parsedGen.data.retry) {
    live.retry = {
      attempt: parsedGen.data.attempt,
      at: parsedGen.data.retry.at,
      error: parsedGen.data.retry.error,
    }
  }

  return {
    live,
    hasActiveRun: parsedRun.success,
    hasActiveCompaction: compactions.length > 0,
  }
}

const imagePartSchema = z.object({ type: z.literal('image') }).passthrough()

export function projectInboxQueue(
  docs: Readonly<Record<string, JsonObject>>,
  queuedTextFor?: (submissionId: number) => string | undefined,
  queuedDraftFor?: (submissionId: number) => string | undefined
): { steering: string[]; followUp: string[]; items: OpenPiQueuedItem[] } {
  const parsed = inboxDocSchema.safeParse(docs['pi.inbox'])
  if (!parsed.success) return { steering: [], followUp: [], items: [] }
  const steering: string[] = []
  const followUp: string[] = []
  const items: OpenPiQueuedItem[] = []
  for (const item of parsed.data.items ?? []) {
    if (
      item.mode === 'write' ||
      item.id <= 0 ||
      item.entry?.kind === ORCHESTRATOR_REVIEW_ENTRY_KIND
    ) {
      continue
    }
    const hasImages =
      Array.isArray(item.content) && item.content.some((p) => imagePartSchema.safeParse(p).success)
    const rawExtracted = extractTextContent(item.content)
    const fallbackDraft = stripInjectedContextPrefix(rawExtracted)
    const draftText = queuedDraftFor?.(item.id) ?? fallbackDraft
    const hasNonTextParts = Array.isArray(item.content) && item.content.length > 0
    const displayText =
      queuedTextFor?.(item.id) ??
      (fallbackDraft ||
        (hasImages
          ? '[image input]'
          : hasNonTextParts
            ? '(queued message)'
            : rawExtracted
              ? '(attached context)'
              : ''))
    if (!displayText) continue
    if (item.mode === 'steer') steering.push(displayText)
    else followUp.push(displayText)
    const projected: OpenPiQueuedItem = { id: item.id, mode: item.mode, text: displayText }
    if (draftText) projected.draftText = draftText
    if (hasImages) projected.hasImages = true
    items.push(projected)
  }
  return { steering, followUp, items }
}
