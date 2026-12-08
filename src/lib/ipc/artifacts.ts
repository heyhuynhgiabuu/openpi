import { z } from 'zod'

// ─── Sub-agent file artifacts ───────────────────────────────────────────────

export const subagentArtifactStatusSchema = z.enum(['running', 'completed', 'failed'])
export const subagentArtifactSchema = z.object({
  id: z.string(),
  taskId: z.string().optional(),
  conversationId: z.string().optional(),
  agent: z.string(),
  prompt: z.string(),
  context: z.string(),
  result: z.string().nullable(),
  status: subagentArtifactStatusSchema,
  createdAt: z.number(),
  completedAt: z.number().nullable(),
  filePath: z.string(),
})
export type SubagentArtifact = z.infer<typeof subagentArtifactSchema>

export const todoListItemSchema = z.object({
  text: z.string(),
  checked: z.boolean(),
})
export const todoListFileSchema = z.object({
  source: z.string(),
  openCount: z.number(),
  items: z.array(todoListItemSchema),
})
export type TodoListFile = z.infer<typeof todoListFileSchema>

export const artifactUpdateSchema = z.object({
  artifacts: z.array(subagentArtifactSchema),
  todoFiles: z.array(todoListFileSchema).default([]),
  timestamp: z.number(),
})
export type ArtifactUpdate = z.infer<typeof artifactUpdateSchema>
