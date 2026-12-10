import { z } from 'zod'

// ─── Git source control schemas ──────────────────────────────────────────────────

export const gitChangedFileSchema = z.object({
  path: z.string(),
  /** Single character git status code */
  status: z.enum(['M', 'A', 'D', 'R', '?', 'U']),
  /** True if this change is in the staging index */
  staged: z.boolean(),
  added: z.number(),
  removed: z.number(),
})
export type GitChangedFile = z.infer<typeof gitChangedFileSchema>

export const gitOperationSchema = z.enum(['none', 'merge', 'rebase', 'cherry-pick'])
export type GitOperation = z.infer<typeof gitOperationSchema>

export const gitStatusResultSchema = z.object({
  branch: z.string(),
  upstream: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  isDetached: z.boolean(),
  hasConflicts: z.boolean(),
  operation: gitOperationSchema,
  stashCount: z.number(),
  totalAdded: z.number(),
  totalRemoved: z.number(),
  files: z.array(gitChangedFileSchema),
})
export type GitStatusResult = z.infer<typeof gitStatusResultSchema>

export const gitStageSchema = z.object({ path: z.string() })
export type GitStageRequest = z.infer<typeof gitStageSchema>

export const gitUnstageSchema = z.object({ path: z.string() })
export type GitUnstageRequest = z.infer<typeof gitUnstageSchema>

export const gitCommitSchema = z.object({
  /** File paths to stage and commit (never empty) */
  paths: z.array(z.string()).min(1),
  message: z.string().min(1),
  push: z.boolean().default(false),
  amend: z.boolean().default(false),
  signoff: z.boolean().default(false),
})
export type GitCommitRequest = z.infer<typeof gitCommitSchema>

export const gitDiscardSchema = z.object({ path: z.string() })
export type GitDiscardRequest = z.infer<typeof gitDiscardSchema>

export const gitSyncActionSchema = z.enum(['fetch', 'pull', 'pull-rebase', 'push'])
export type GitSyncAction = z.infer<typeof gitSyncActionSchema>

export const gitSyncSchema = z.object({ action: gitSyncActionSchema })
export type GitSyncRequest = z.infer<typeof gitSyncSchema>

export const gitSyncResultSchema = z.object({
  ok: z.boolean(),
  action: gitSyncActionSchema,
  output: z.string(),
})
export type GitSyncResult = z.infer<typeof gitSyncResultSchema>

export const gitBranchRefSchema = z.object({
  name: z.string(),
  label: z.string(),
  commit: z.string(),
  current: z.boolean(),
  remote: z.boolean(),
  worktreePath: z.string().optional(),
})
export type GitBranchRef = z.infer<typeof gitBranchRefSchema>

export const gitStashEntrySchema = z.object({
  index: z.number(),
  hash: z.string(),
  message: z.string(),
  date: z.string(),
})
export type GitStashEntry = z.infer<typeof gitStashEntrySchema>

export const gitRefsResultSchema = z.object({
  branches: z.array(gitBranchRefSchema),
  stashes: z.array(gitStashEntrySchema),
})
export type GitRefsResult = z.infer<typeof gitRefsResultSchema>

export const gitCheckoutBranchSchema = z.object({ branch: z.string().min(1) })
export type GitCheckoutBranchRequest = z.infer<typeof gitCheckoutBranchSchema>

export const gitCheckoutBranchResultSchema = z.object({
  ok: z.boolean(),
  branch: z.string(),
  output: z.string(),
})
export type GitCheckoutBranchResult = z.infer<typeof gitCheckoutBranchResultSchema>

export const gitCreateBranchSchema = z.object({
  name: z.string().min(1).max(200),
})
export type GitCreateBranchRequest = z.infer<typeof gitCreateBranchSchema>

export const gitStashActionSchema = z.object({
  index: z.number().int().nonnegative(),
})
export type GitStashActionRequest = z.infer<typeof gitStashActionSchema>

export const gitCreateBranchResultSchema = z.object({
  ok: z.boolean(),
  name: z.string(),
  output: z.string(),
})
export type GitCreateBranchResult = z.infer<typeof gitCreateBranchResultSchema>

export const gitStashActionResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
})
export type GitStashActionResult = z.infer<typeof gitStashActionResultSchema>
