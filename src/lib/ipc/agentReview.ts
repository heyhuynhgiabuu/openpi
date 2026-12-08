import { z } from 'zod'

// ─── Agent post-tool review schemas ─────────────────────────────────────────

export const agentReviewChangeStatusSchema = z.enum(['created', 'modified', 'deleted'])
export type AgentReviewChangeStatus = z.infer<typeof agentReviewChangeStatusSchema>

/** One keepable/revertable region of a modified file, with 1-based line starts. */
export const agentReviewHunkSchema = z.object({
  index: z.number(),
  beforeStart: z.number(),
  afterStart: z.number(),
  added: z.number(),
  removed: z.number(),
})
export type AgentReviewHunk = z.infer<typeof agentReviewHunkSchema>

export const agentReviewChangeSchema = z.object({
  id: z.string(),
  path: z.string(),
  toolCallId: z.string(),
  toolName: z.string(),
  status: agentReviewChangeStatusSchema,
  createdAt: z.number(),
  diff: z.string(),
  beforeContent: z.string().nullable(),
  afterContent: z.string().nullable(),
  totalAdded: z.number(),
  totalRemoved: z.number(),
  truncated: z.boolean(),
  /** Empty for created/deleted files and for truncated diffs — those stay whole-file. */
  hunks: z.array(agentReviewHunkSchema),
})
export type AgentReviewChange = z.infer<typeof agentReviewChangeSchema>

export const agentReviewSummarySchema = z.object({
  changes: z.array(agentReviewChangeSchema),
})
export type AgentReviewSummary = z.infer<typeof agentReviewSummarySchema>

export const agentReviewChangeRequestSchema = z.object({ id: z.string().min(1) })

export const agentReviewHunkRequestSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().min(0),
})
export type AgentReviewChangeRequest = z.infer<typeof agentReviewChangeRequestSchema>

export const agentReviewClearRequestSchema = z
  .object({ cwd: z.string().min(1).optional() })
  .optional()
  .default({})
export type AgentReviewClearRequest = z.infer<typeof agentReviewClearRequestSchema>
