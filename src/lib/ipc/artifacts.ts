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

/** relPath is pasted into prompts — control chars, backticks, and angle brackets are refused. */
// eslint-disable-next-line no-control-regex -- deliberately matching control characters to reject them
const UNSAFE_ARTIFACT_PATH_CHARS = /[\u0000-\u001f\u007f`<>]/u
// eslint-disable-next-line no-control-regex -- deliberately matching control characters to strip them
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g

export const artifactDocumentSchema = z.object({
  kind: artifactDocumentKindSchema,
  relPath: z
    .string()
    .max(512)
    .refine((p) => !UNSAFE_ARTIFACT_PATH_CHARS.test(p)),
  // From file content, so it is normalized rather than rejected.
  title: z
    .string()
    .max(200)
    .transform((t) => t.replace(CONTROL_CHARS, ' ')),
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
