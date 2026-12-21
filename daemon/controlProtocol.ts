import { z } from 'zod'

export const controlRequestSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('status') }).strict(),
  z.object({ op: z.literal('pair') }).strict(),
  z.object({ op: z.literal('stop') }).strict(),
  z.object({ op: z.literal('devices.list') }).strict(),
  z
    .object({
      op: z.literal('devices.revoke'),
      deviceId: z.number().int().positive(),
    })
    .strict(),
  z.object({ op: z.literal('workspace.list') }).strict(),
  z
    .object({
      op: z.literal('workspace.add'),
      path: z.string().trim().min(1),
    })
    .strict(),
])

export type ControlRequest = z.infer<typeof controlRequestSchema>

export const controlResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.unknown() }).strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.string(),
      code: z.string().optional(),
    })
    .strict(),
])

export type ControlResponse = z.infer<typeof controlResponseSchema>

export const controlStatusResultSchema = z.object({
  state: z.enum(['starting', 'running', 'stopping']),
  pid: z.number().int().positive(),
  version: z.string(),
  startedAt: z.string(),
  dataDir: z.string(),
  endpoint: z.string(),
  host: z.string().optional(),
  port: z.number().int().nonnegative(),
  socketPath: z.string().optional(),
  controlSocketPath: z.string(),
  ui: z.enum(['renderer', 'pwa', 'none']),
  controlEnabled: z.boolean(),
  allowedOrigins: z.array(z.string()),
  cipherSource: z.enum(['key_file', 'credentials_dir', 'env', 'unavailable']),
  workspaceCount: z.number().int().nonnegative(),
  activeDeviceCount: z.number().int().nonnegative(),
})

export type ControlStatusResult = z.infer<typeof controlStatusResultSchema>

export const controlPairResultSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  expiresAt: z.number().int().positive(),
  endpoint: z.string(),
  allowedOrigins: z.array(z.string()),
})

export type ControlPairResult = z.infer<typeof controlPairResultSchema>

export const controlStopResultSchema = z.object({
  stopping: z.literal(true),
})

export type ControlStopResult = z.infer<typeof controlStopResultSchema>

export const controlDeviceItemSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
})

export type ControlDeviceItem = z.infer<typeof controlDeviceItemSchema>

export const controlWorkspaceItemSchema = z.object({
  path: z.string(),
  displayName: z.string(),
  sessionCount: z.number().int().nonnegative(),
  lastOpenedAt: z.string().nullable(),
})

export type ControlWorkspaceItem = z.infer<typeof controlWorkspaceItemSchema>
