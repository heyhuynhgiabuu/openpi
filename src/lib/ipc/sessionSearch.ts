import { z } from 'zod'

export const SESSION_SEARCH_MAX_QUERY_LEN = 256
export const SESSION_SEARCH_MAX_LIMIT = 50
export const SESSION_SEARCH_DEFAULT_LIMIT = 15

export const sessionSearchRequestSchema = z
  .object({
    query: z.string().min(1).max(SESSION_SEARCH_MAX_QUERY_LEN),
    workspacePath: z.string().min(1).max(1024).optional(),
    limit: z.number().int().min(1).max(SESSION_SEARCH_MAX_LIMIT).optional(),
  })
  .strict()

export const sessionSearchHitSchema = z.object({
  conversationId: z.number().int().positive(),
  entryId: z.number().int().positive(),
  workspacePath: z.string(),
  role: z.string(),
  title: z.string(),
  snippet: z.string(),
})
export type SessionSearchHit = z.infer<typeof sessionSearchHitSchema>

export const sessionSearchResultSchema = z.object({
  hits: z.array(sessionSearchHitSchema),
})
export type SessionSearchResult = z.infer<typeof sessionSearchResultSchema>
