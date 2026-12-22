import { z } from 'zod'
import { isSafeOAuthAuthorizationUrl } from '../mcpOAuthUrl'

export const mcpSafeAuthorizationUrlSchema = z
  .string()
  .min(1)
  .max(8_192)
  .refine(isSafeOAuthAuthorizationUrl, 'Unsafe OAuth authorization URL')

export const mcpSignInResultSchema = z
  .discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      pending: z.literal(true).optional(),
      authorizationUrl: mcpSafeAuthorizationUrlSchema.optional(),
      redirectUrl: z.string().min(1).max(2_048).optional(),
    }),
    z.object({
      ok: z.literal(false),
      cancelled: z.boolean().optional(),
      error: z.string().optional(),
    }),
  ])
  .superRefine((result, ctx) => {
    if (result.ok && result.pending === true && !result.authorizationUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['authorizationUrl'],
        message: 'authorizationUrl is required when pending is true',
      })
    }
  })
export type McpSignInResult = z.infer<typeof mcpSignInResultSchema>

export const mcpCompleteSignInRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    redirectUrl: z.string().trim().min(1).max(8_192),
  })
  .strict()
export type McpCompleteSignInRequest = z.infer<typeof mcpCompleteSignInRequestSchema>

export const mcpOAuthEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    serverName: z.string().min(1),
    authorizationUrl: mcpSafeAuthorizationUrlSchema,
    redirectUrl: z.string().min(1).max(2_048).optional(),
  }),
  z.object({
    type: z.literal('success'),
    serverName: z.string().min(1),
  }),
  z.object({
    type: z.literal('cancelled'),
    serverName: z.string().min(1),
  }),
  z.object({
    type: z.literal('error'),
    serverName: z.string().min(1),
    message: z.string().min(1),
  }),
])
export type McpOAuthEvent = z.infer<typeof mcpOAuthEventSchema>
export type McpOAuthAuthEvent = Extract<McpOAuthEvent, { type: 'auth' }>
