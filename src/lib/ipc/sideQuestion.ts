import { z } from 'zod'

export const sideQuestionTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string(),
})
export type SideQuestionTurn = z.infer<typeof sideQuestionTurnSchema>

export const sideQuestionAskRequestSchema = z.object({
  requestId: z.string().min(1),
  question: z.string().min(1).max(32_000),
  attachedFiles: z.array(z.string().min(1)).max(12).optional().default([]),
  history: z.array(sideQuestionTurnSchema).max(20).optional().default([]),
  provider: z.string().min(1).optional(),
  modelId: z.string().min(1).optional(),
})
export type SideQuestionAskRequest = z.infer<typeof sideQuestionAskRequestSchema>

export const sideQuestionAbortRequestSchema = z.object({
  requestId: z.string().min(1),
})
export type SideQuestionAbortRequest = z.infer<typeof sideQuestionAbortRequestSchema>

export const sideQuestionUsageSchema = z.object({
  input: z.number(),
  output: z.number(),
  total: z.number(),
})

export const sideQuestionEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('delta'),
    requestId: z.string().min(1),
    delta: z.string(),
  }),
  z.object({
    type: z.literal('done'),
    requestId: z.string().min(1),
    text: z.string(),
    model: z.string().optional(),
    usage: sideQuestionUsageSchema.optional(),
  }),
  z.object({
    type: z.literal('error'),
    requestId: z.string().min(1),
    error: z.string(),
  }),
])
export type SideQuestionEvent = z.infer<typeof sideQuestionEventSchema>
