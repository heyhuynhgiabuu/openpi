import { z } from 'zod'

/**
 * Zod schemas for projected subagent nodes and subagent control IPC requests.
 * Re-exported from `conversationView.ts` so all existing imports stay stable.
 */

export const subagentFailoverTrailEntrySchema = z.object({
  model: z.string().min(1),
  reason: z.string(),
})
export type SubagentFailoverTrailEntry = z.infer<typeof subagentFailoverTrailEntrySchema>

export const openPiSubagentNodeSchema = z.object({
  taskId: z.number().int(),
  kind: z.string(),
  conversationId: z.number().int(),
  ownerTaskId: z.number().int().optional(),
  childConversationIds: z.array(z.number().int()),
  status: z.enum([
    'pending',
    'running',
    'waiting',
    'sleeping',
    'completing',
    'completed',
    'failed',
    'aborted',
    'stopped',
  ]),
  phase: z.string().optional(),
  background: z.boolean(),
  abortRequested: z.boolean(),
  title: z.string().optional(),
  name: z.string().optional(),
  preset: z.string().nullable().optional(),
  taskPreview: z.string().optional(),
  childStatus: z.enum(['idle', 'running']).optional(),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
  failure: z.string().optional(),
  model: z.string().optional(),
  thinkingLevel: z.string().optional(),
  failoverTrail: z.array(subagentFailoverTrailEntrySchema).optional(),
})
export type OpenPiSubagentNode = z.infer<typeof openPiSubagentNodeSchema>

export const stopSubagentRequestSchema = z
  .object({
    parentConversationId: z.number().int().positive(),
    name: z.string().min(1).optional(),
    childConversationId: z.number().int().positive().optional(),
  })
  .refine((v) => v.name !== undefined || v.childConversationId !== undefined, {
    message: 'name or childConversationId is required',
  })
export type StopSubagentRequest = z.infer<typeof stopSubagentRequestSchema>

export const stopSubagentResultSchema = z.object({
  stopped: z.boolean(),
  name: z.string().optional(),
  conversationId: z.number().int().optional(),
})
export type StopSubagentResult = z.infer<typeof stopSubagentResultSchema>

export const sendSubagentMessageRequestSchema = z.object({
  parentConversationId: z.number().int().positive(),
  childConversationId: z.number().int().positive(),
  message: z.string().trim().min(1).max(32_000),
  mode: z.enum(['steer', 'followUp']).default('followUp'),
})
export type SendSubagentMessageRequest = z.infer<typeof sendSubagentMessageRequestSchema>

export const sendSubagentMessageResultSchema = z.object({
  sent: z.boolean(),
  conversationId: z.number().int(),
  mode: z.enum(['steer', 'followUp']),
  error: z.string().optional(),
})
export type SendSubagentMessageResult = z.infer<typeof sendSubagentMessageResultSchema>
