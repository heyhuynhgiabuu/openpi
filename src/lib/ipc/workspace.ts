import { z } from 'zod'

export const pickWorkspaceResultSchema = z.object({
  cancelled: z.boolean(),
  path: z.string().optional(),
})
export type PickWorkspaceResult = z.infer<typeof pickWorkspaceResultSchema>

export const gitBranchSchema = z.object({
  cwd: z.string().min(1),
})
export type GitBranchRequest = z.infer<typeof gitBranchSchema>

// ─── Workspace index & trust ────────────────────────────────────────────────

export const workspaceInfoSchema = z.object({
  path: z.string(),
  displayName: z.string(),
  lastOpenedAt: z.string().nullable(),
  sessionCount: z.number(),
})
export type WorkspaceInfo = z.infer<typeof workspaceInfoSchema>

export const gitBranchInfoSchema = z.object({
  branch: z.string().nullable(),
})
export type GitBranchInfo = z.infer<typeof gitBranchInfoSchema>

export const workspaceSummaryRequestSchema = z.object({
  cwd: z.string().min(1),
})
export type WorkspaceSummaryRequest = z.infer<typeof workspaceSummaryRequestSchema>

export const workspaceSummaryInfoSchema = z.object({
  cwd: z.string(),
  displayName: z.string(),
  branch: z.string().nullable(),
  lastModifiedAt: z.string().nullable(),
})
export type WorkspaceSummaryInfo = z.infer<typeof workspaceSummaryInfoSchema>

export const workspaceTrustRequestSchema = z.object({
  cwd: z.string().min(1),
  trusted: z.boolean(),
})
export type WorkspaceTrustRequest = z.infer<typeof workspaceTrustRequestSchema>

export const workspaceTrustResultSchema = z.object({
  cwd: z.string(),
  trusted: z.boolean(),
  trustedAt: z.string().nullable(),
})
export type WorkspaceTrustResult = z.infer<typeof workspaceTrustResultSchema>

export const pathProtectionRequestSchema = z.object({
  path: z.string().min(1),
  workspacePath: z.string().nullable().optional(),
})
export type PathProtectionRequest = z.infer<typeof pathProtectionRequestSchema>

export const pathProtectionResultSchema = z.object({
  protected: z.boolean(),
  level: z.enum(['hard', 'soft', 'scope']).nullable(),
  rule: z.string().nullable(),
  reason: z.string().nullable(),
})
export type PathProtectionResult = z.infer<typeof pathProtectionResultSchema>

export const networkProxyStatusSchema = z.object({
  mode: z.enum(['system', 'direct', 'fixed_servers']),
  proxyRules: z.string().nullable(),
  proxyBypassRules: z.string().nullable(),
  envSources: z.array(z.string()),
  warnings: z.array(z.string()),
})
export type NetworkProxyStatus = z.infer<typeof networkProxyStatusSchema>

export const diagnosticsBundleSchema = z.object({
  generatedAt: z.string(),
  app: z.record(z.unknown()),
  runtime: z.record(z.unknown()),
  workspace: z.record(z.unknown()),
  sidecar: z.record(z.unknown()),
  resources: z.record(z.unknown()).nullable(),
  git: z.record(z.unknown()).nullable(),
  database: z.record(z.unknown()),
  network: networkProxyStatusSchema.optional(),
  notes: z.array(z.string()),
})
export type DiagnosticsBundle = z.infer<typeof diagnosticsBundleSchema>

export const workbenchContextSchema = z.object({
  visibleFile: z.string().nullable(),
  visibleFileAbs: z.string().nullable(),
  // Renderer caps its snippets at this size; enforced here so the prompt prefix
  // does not depend on renderer discipline.
  terminalOutput: z.string().max(2_000).nullable(),
})
export type WorkbenchContextPayload = z.infer<typeof workbenchContextSchema>
