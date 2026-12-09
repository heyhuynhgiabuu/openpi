import { z } from 'zod'

export const detectedRemotePlatformSchema = z.object({
  platform: z.enum(['linux', 'android', 'darwin', 'windows']),
  arch: z.enum(['x64', 'arm64']),
  home: z.string(),
  shell: z.enum(['cmd', 'powershell']).optional(),
  warnings: z.array(z.string()).default([]),
})
export type DetectedRemotePlatformInfo = z.infer<typeof detectedRemotePlatformSchema>

export const remoteTargetSummarySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  user: z.string().nullable(),
  port: z.number().int().min(1).max(65535).nullable(),
  identityFile: z.string().nullable(),
  configFile: z.string().nullable(),
  loginShell: z.boolean(),
  hostKeyAlias: z.string().min(1),
  hostKeyTrusted: z.boolean(),
  detectedPlatform: detectedRemotePlatformSchema.nullable(),
  createdAt: z.string(),
  lastConnectedAt: z.string().nullable(),
})
export type RemoteTargetSummary = z.infer<typeof remoteTargetSummarySchema>

export const saveRemoteTargetRequestSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  label: z.string().max(120).default(''),
  host: z.string().trim().min(1).max(255),
  user: z.string().trim().max(128).nullable().optional(),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  identityFile: z.string().trim().max(1024).nullable().optional(),
  configFile: z.string().trim().max(1024).nullable().optional(),
  loginShell: z.boolean().optional(),
})
export type SaveRemoteTargetRequest = z.infer<typeof saveRemoteTargetRequestSchema>

export const remoteTargetIdRequestSchema = z.object({
  id: z.string().min(1).max(64),
})
export type RemoteTargetIdRequest = z.infer<typeof remoteTargetIdRequestSchema>

export const scanSshHostKeyResultSchema = z.object({
  targetId: z.string(),
  host: z.string(),
  hostKeyAlias: z.string(),
  lines: z.array(z.string()),
  fingerprints: z.array(z.string()),
  alreadyTrusted: z.boolean(),
})
export type ScanSshHostKeyResult = z.infer<typeof scanSshHostKeyResultSchema>

export const acceptSshHostKeyRequestSchema = z.object({
  id: z.string().min(1).max(64),
  lines: z.array(z.string().min(1)).min(1),
})
export type AcceptSshHostKeyRequest = z.infer<typeof acceptSshHostKeyRequestSchema>

export const testSshTargetResultSchema = z.object({
  ok: z.boolean(),
  platform: detectedRemotePlatformSchema.optional(),
  error: z.string().optional(),
  hostKeyStatus: z.enum(['trusted', 'unknown', 'changed']).optional(),
})
export type TestSshTargetResult = z.infer<typeof testSshTargetResultSchema>

export const addRemoteWorkspaceRequestSchema = z.object({
  targetId: z.string().min(1).max(64),
  remoteCwd: z.string().trim().min(1).max(4096),
})
export type AddRemoteWorkspaceRequest = z.infer<typeof addRemoteWorkspaceRequestSchema>

export const addRemoteWorkspaceResultSchema = z.object({
  workspaceKey: z.string().min(1),
  displayName: z.string().min(1),
})
export type AddRemoteWorkspaceResult = z.infer<typeof addRemoteWorkspaceResultSchema>
