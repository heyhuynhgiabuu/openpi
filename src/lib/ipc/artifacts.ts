import { z } from 'zod'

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
  todoFiles: z.array(todoListFileSchema).default([]),
  timestamp: z.number(),
})
export type ArtifactUpdate = z.infer<typeof artifactUpdateSchema>
