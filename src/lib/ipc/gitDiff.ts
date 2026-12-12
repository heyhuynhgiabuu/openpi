import { z } from 'zod'

export const gitFileDiffSchema = z.object({
  path: z.string(),
  /** Raw unified diff string from `git diff` — fallback for patch-only rendering. */
  rawPatch: z.string(),
  oldContent: z.string().optional(),
  newContent: z.string().optional(),
  totalAdded: z.number(),
  totalRemoved: z.number(),
  isNew: z.boolean(),
  isDeleted: z.boolean(),
  /** Set when only the start of a large untracked file is shown: the file's full size in bytes. */
  truncatedFromBytes: z.number().int().nonnegative().optional(),
})
export type GitFileDiff = z.infer<typeof gitFileDiffSchema>

export const gitDiffRequestSchema = z.object({
  path: z.string(),
  cwd: z.string().optional(),
  scope: z.enum(['unstaged', 'staged', 'branch', 'auto']).optional(),
  baseBranch: z.string().optional(),
})
export type GitDiffRequest = z.infer<typeof gitDiffRequestSchema>

// ─── Phase 3: Scoped diffs & hunk operations ────────────────────────────────

export const gitStagedDiffRequestSchema = z
  .object({ cwd: z.string().optional() })
  .optional()
  .default({})
export type GitStagedDiffRequest = z.infer<typeof gitStagedDiffRequestSchema>

export const gitBranchDiffRequestSchema = z.object({
  baseBranch: z.string().optional(),
  cwd: z.string().optional(),
})
export type GitBranchDiffRequest = z.infer<typeof gitBranchDiffRequestSchema>

export const gitBranchBaseResultSchema = z.object({
  base: z.string(),
})
export type GitBranchBaseResult = z.infer<typeof gitBranchBaseResultSchema>

export const gitHunkActionSchema = z.object({
  path: z.string().min(1),
  hunkPatch: z.string().min(1),
  cwd: z.string().optional(),
})
export type GitHunkActionRequest = z.infer<typeof gitHunkActionSchema>

// ─── Git commit history & diffs ─────────────────────────────────────────────

export const gitHistoryCommitSchema = z.object({
  hash: z.string(),
  shortHash: z.string(),
  parentHashes: z.array(z.string()),
  message: z.string(),
  date: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  refs: z.string(),
  graph: z.string(), // ASCII graph line from git log --graph (kept for backwards compat)
  stats: z.string(), // File change stats from git show --stat
})
export type GitHistoryCommit = z.infer<typeof gitHistoryCommitSchema>

/**
 * A single cell in the commit graph at a column position.
 */
export const gitGraphColumnSchema = z.object({
  col: z.number(),
  char: z.string(), // '*', '|', '/', '\\', ' ', '.', '-', '_'
})
export type GitGraphColumn = z.infer<typeof gitGraphColumnSchema>

/**
 * A row in the commit graph — corresponds to one output line from `git log --graph`.
 * commitHash is present for commit rows, absent for graph-only continuation rows.
 */
export const gitGraphRowSchema = z.object({
  columns: z.array(gitGraphColumnSchema),
  commitHash: z.string().optional(),
})
export type GitGraphRow = z.infer<typeof gitGraphRowSchema>

export const gitHistoryRequestSchema = z
  .object({
    query: z.string().optional().default(''),
    limit: z.number().int().min(1).max(200).optional().default(100),
  })
  .optional()
  .default({})
export type GitHistoryRequest = z.infer<typeof gitHistoryRequestSchema>

export const gitHistoryResultSchema = z.object({
  commits: z.array(gitHistoryCommitSchema),
  graphRows: z.array(gitGraphRowSchema),
})
export type GitHistoryResult = z.infer<typeof gitHistoryResultSchema>

export const gitCommitDiffRequestSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{4,64}$/i, 'Invalid commit hash'),
  path: z.string().optional(),
  cwd: z.string().optional(),
})
export type GitCommitDiffRequest = z.infer<typeof gitCommitDiffRequestSchema>

export const generateCommitMessageResultSchema = z.object({
  message: z.string(),
})
export type GenerateCommitMessageResult = z.infer<typeof generateCommitMessageResultSchema>
