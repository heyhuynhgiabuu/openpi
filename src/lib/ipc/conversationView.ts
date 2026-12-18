import { z } from 'zod'
import { openPiOrchestratorViewSchema, type OpenPiOrchestratorView } from './orchestrator'
import {
  openPiSubagentNodeSchema,
  sendSubagentMessageRequestSchema,
  sendSubagentMessageResultSchema,
  stopSubagentRequestSchema,
  stopSubagentResultSchema,
  subagentFailoverTrailEntrySchema,
  type OpenPiSubagentNode,
  type SendSubagentMessageRequest,
  type SendSubagentMessageResult,
  type StopSubagentRequest,
  type StopSubagentResult,
  type SubagentFailoverTrailEntry,
} from './subagentView'

export {
  openPiOrchestratorViewSchema,
  openPiSubagentNodeSchema,
  type OpenPiOrchestratorView,
  sendSubagentMessageRequestSchema,
  sendSubagentMessageResultSchema,
  stopSubagentRequestSchema,
  stopSubagentResultSchema,
  subagentFailoverTrailEntrySchema,
  type OpenPiSubagentNode,
  type SendSubagentMessageRequest,
  type SendSubagentMessageResult,
  type StopSubagentRequest,
  type StopSubagentResult,
  type SubagentFailoverTrailEntry,
}

/**
 * OpenPi-owned structural conversation read model (`OpenPiConversationView`) and
 * `@earendil-works/chord/delta` wire patch envelope shared by Desktop IPC and Phase 9 PWA SSE.
 */

export const openPiConversationModelSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  name: z.string().optional(),
  reasoning: z.boolean().optional(),
  contextWindow: z.number().optional(),
})
export type OpenPiConversationModel = z.infer<typeof openPiConversationModelSchema>

export const openPiEntryUsageSchema = z.object({
  input: z.number().optional(),
  output: z.number().optional(),
  cacheRead: z.number().optional(),
  cacheWrite: z.number().optional(),
  totalTokens: z.number().optional(),
  cost: z.number().optional(),
})
export type OpenPiEntryUsage = z.infer<typeof openPiEntryUsageSchema>

export const openPiBashEntrySchema = z.object({
  command: z.string(),
  output: z.string(),
  exitCode: z.number().optional(),
  cancelled: z.boolean().optional(),
  truncated: z.boolean().optional(),
})
export type OpenPiBashEntry = z.infer<typeof openPiBashEntrySchema>

export const openPiConversationEntrySchema = z.object({
  id: z.number().int(),
  kind: z.string(),
  timestamp: z.number(),
  role: z.enum(['user', 'assistant', 'toolResult', 'system', 'compaction', 'bash', 'custom']),
  content: z.unknown(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  isError: z.boolean().optional(),
  stopReason: z.string().optional(),
  errorMessage: z.string().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  compactionSummary: z.string().optional(),
  bash: openPiBashEntrySchema.optional(),
  usage: openPiEntryUsageSchema.optional(),
  details: z.unknown().optional(),
})
export type OpenPiConversationEntry = z.infer<typeof openPiConversationEntrySchema>

export const openPiToolSlotSchema = z.object({
  callId: z.string(),
  name: z.string(),
  status: z.enum(['pending', 'running', 'sleeping', 'waiting', 'done']),
  taskId: z.number().int().optional(),
  output: z.string().optional(),
  droppedBytes: z.number().int().optional(),
  droppedLines: z.number().int().optional(),
  entryId: z.number().int().optional(),
  unoffered: z.boolean().optional(),
  details: z.unknown().optional(),
})
export type OpenPiToolSlot = z.infer<typeof openPiToolSlotSchema>

export const openPiNestedToolSlotSchema = z.object({
  callId: z.string(),
  parentCallId: z.string(),
  parentTaskId: z.number().int(),
  taskId: z.number().int(),
  name: z.string(),
  status: z.enum(['pending', 'running', 'sleeping', 'waiting', 'done']),
  arguments: z.record(z.string(), z.unknown()),
  output: z.string().optional(),
  summary: z
    .object({
      isError: z.boolean(),
      durationMs: z.number().optional(),
      error: z.string().optional(),
    })
    .optional(),
})
export type OpenPiNestedToolSlot = z.infer<typeof openPiNestedToolSlotSchema>

export const openPiCompactionStatusSchema = z.object({
  taskId: z.number().int(),
  trigger: z.enum(['manual', 'threshold', 'overflow']),
  blocking: z.boolean(),
  attempt: z.number().int(),
  retry: z
    .object({
      at: z.number(),
      error: z.string(),
    })
    .optional(),
})
export type OpenPiCompactionStatus = z.infer<typeof openPiCompactionStatusSchema>

export const openPiLiveStateSchema = z.object({
  streamingMessage: z.unknown().optional(),
  tools: z.array(openPiToolSlotSchema),
  nestedTools: z.array(openPiNestedToolSlotSchema),
  compactions: z.array(openPiCompactionStatusSchema),
  compactionFailure: z
    .object({
      taskId: z.number().int(),
      trigger: z.enum(['manual', 'threshold', 'overflow']),
      error: z.string(),
    })
    .optional(),
  runFailure: z
    .object({
      reason: z.string(),
      detail: z.string().optional(),
      /** Set by main when the failure is a dead OAuth refresh token. */
      authProvider: z.string().min(1).optional(),
    })
    .optional(),
  retry: z
    .object({
      attempt: z.number().int(),
      at: z.number(),
      error: z.string(),
    })
    .optional(),
})
export type OpenPiLiveState = z.infer<typeof openPiLiveStateSchema>

export const openPiQueuedItemSchema = z.object({
  id: z.number().int().positive(),
  mode: z.enum(['steer', 'followUp']),
  text: z.string(),
  draftText: z.string().optional(),
  hasImages: z.boolean().optional(),
})
export type OpenPiQueuedItem = z.infer<typeof openPiQueuedItemSchema>

export const abortSubmissionRequestSchema = z.object({
  conversationId: z.number().int().positive(),
  submissionId: z.number().int().positive(),
})
export type AbortSubmissionRequest = z.infer<typeof abortSubmissionRequestSchema>

export const abortSubmissionResultSchema = z.object({
  status: z.enum(['aborted', 'already_placed', 'settled', 'not_found']),
})
export type AbortSubmissionResult = z.infer<typeof abortSubmissionResultSchema>

export const openPiConversationViewSchema = z.object({
  conversationId: z.number().int(),
  sessionId: z.string(),
  sessionName: z.string().nullable(),
  cwd: z.string(),
  status: z.enum(['idle', 'running', 'compacting', 'error']),
  model: openPiConversationModelSchema.nullable(),
  thinkingLevel: z.string().nullable(),
  entries: z.array(openPiConversationEntrySchema),
  hasMoreBefore: z.boolean(),
  beforeEntryId: z.number().int().nullable(),
  live: openPiLiveStateSchema,
  queue: z.object({
    steering: z.array(z.string()),
    followUp: z.array(z.string()),
    items: z.array(openPiQueuedItemSchema).optional(),
  }),
  subagents: z.array(openPiSubagentNodeSchema),
  orchestrator: openPiOrchestratorViewSchema.optional(),
})
export type OpenPiConversationView = z.infer<typeof openPiConversationViewSchema>

export const conversationViewPatchSchema = z.object({
  conversationId: z.number().int(),
  seq: z.number().int().nonnegative(),
  isBase: z.boolean(),
  ops: z.array(z.unknown()),
})
export type ConversationViewPatch = z.infer<typeof conversationViewPatchSchema>

export const conversationViewSubscribeRequestSchema = z.object({
  conversationId: z.number().int().positive(),
})
export type ConversationViewSubscribeRequest = z.infer<
  typeof conversationViewSubscribeRequestSchema
>

export const conversationViewUnsubscribeRequestSchema = z.object({
  conversationId: z.number().int().positive(),
})
export type ConversationViewUnsubscribeRequest = z.infer<
  typeof conversationViewUnsubscribeRequestSchema
>

export const conversationViewLoadOlderRequestSchema = z.object({
  conversationId: z.number().int().positive(),
  beforeEntryId: z.number().int().positive(),
  limit: z.number().int().min(1).max(200).optional(),
})
export type ConversationViewLoadOlderRequest = z.infer<
  typeof conversationViewLoadOlderRequestSchema
>

export const conversationViewLoadOlderResultSchema = z.object({
  entries: z.array(openPiConversationEntrySchema),
  hasMoreBefore: z.boolean(),
  beforeEntryId: z.number().int().nullable(),
})
export type ConversationViewLoadOlderResult = z.infer<typeof conversationViewLoadOlderResultSchema>
