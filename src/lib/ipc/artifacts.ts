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

export const artifactDocumentKindSchema = z.enum(['plan', 'walkthrough'])
export type ArtifactDocumentKind = z.infer<typeof artifactDocumentKindSchema>

export const artifactDocumentSchema = z.object({
  kind: artifactDocumentKindSchema,
  relPath: z.string().max(512),
  title: z.string().max(200),
  status: z.string().max(64).nullable(),
  mtimeMs: z.number(),
})
export type ArtifactDocument = z.infer<typeof artifactDocumentSchema>

export const artifactUpdateSchema = z.object({
  todoFiles: z.array(todoListFileSchema).default([]),
  documents: z.array(artifactDocumentSchema).default([]),
  timestamp: z.number(),
})
export type ArtifactUpdate = z.infer<typeof artifactUpdateSchema>
