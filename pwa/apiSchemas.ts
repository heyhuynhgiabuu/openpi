import { z } from 'zod'

export const remoteCapabilitiesSchema = z.object({
  controlEnabled: z.boolean(),
  hasActiveSession: z.boolean(),
  browserAvailable: z.boolean().optional(),
  multiSession: z.boolean().optional(),
})
export type RemoteCapabilities = z.infer<typeof remoteCapabilitiesSchema>

export const remoteWorkspaceSchema = z.object({
  path: z.string(),
  displayName: z.string(),
  lastOpenedAt: z.string().nullable(),
  sessionCount: z.number(),
})
export type RemoteWorkspaceItem = z.infer<typeof remoteWorkspaceSchema>

export const remoteModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  reasoning: z.boolean(),
  contextWindow: z.number(),
  thinkingLevels: z.array(z.string()).optional(),
})
export type RemoteModelInfo = z.infer<typeof remoteModelSchema>

export const createdConversationSchema = z.object({
  conversationId: z.number().int().positive(),
  sessionPath: z.string(),
  cwd: z.string(),
  model: z.object({ provider: z.string(), modelId: z.string() }),
  thinkingLevel: z.string().nullable(),
})
export type CreatedConversationResult = z.infer<typeof createdConversationSchema>

export const setModelResultSchema = z.object({
  ok: z.literal(true),
  model: z.object({ provider: z.string(), modelId: z.string() }),
  thinkingLevel: z.string(),
})
export type SetModelResult = z.infer<typeof setModelResultSchema>

export const okResponseSchema = z.object({ ok: z.boolean() })
export const workspacesResponseSchema = z.object({ workspaces: z.array(remoteWorkspaceSchema) })
export const modelsResponseSchema = z.object({ models: z.array(remoteModelSchema) })
export const sessionListResponseSchema = z.object({
  sessions: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      workspacePath: z.string(),
      workspaceName: z.string(),
      updatedAt: z.string(),
      lastModel: z.string(),
      cost: z.number(),
    })
  ),
})
