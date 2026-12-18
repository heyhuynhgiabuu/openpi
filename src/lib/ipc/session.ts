import { z } from 'zod'
import { modelInfoSchema } from './providers'

export const MAX_PROMPT_IMAGES = 4
export const MAX_PROMPT_IMAGE_BASE64_LENGTH = 11_000_000

export const promptImageMimeTypeSchema = z.enum([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])
export const promptImageSchema = z.object({
  data: z.string().min(1).max(MAX_PROMPT_IMAGE_BASE64_LENGTH),
  mimeType: promptImageMimeTypeSchema,
})
export type PromptImage = z.infer<typeof promptImageSchema>

export const sessionPromptSchema = z
  .object({
    text: z.string().max(100_000),
    contextPrefix: z.string().min(1).max(100_000).optional(),
    images: z.array(promptImageSchema).max(MAX_PROMPT_IMAGES).optional(),
    requestId: z.string().trim().min(1).max(128).optional(),
  })
  .refine(
    (value) => value.text.length > 0 || (value.images?.length ?? 0) > 0,
    'Prompt must include text or at least one image'
  )
export type SessionPrompt = z.infer<typeof sessionPromptSchema>

export const sessionBashSchema = z.object({
  command: z.string().min(1).max(100_000),
  excludeFromContext: z.boolean().optional(),
})
export type SessionBash = z.infer<typeof sessionBashSchema>

export const bashExecutionResultSchema = z.object({
  output: z.string(),
  exitCode: z.number().optional(),
  cancelled: z.boolean(),
  truncated: z.boolean(),
  fullOutputPath: z.string().optional(),
})
export type BashExecutionResult = z.infer<typeof bashExecutionResultSchema>

export const setModelSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  thinkingLevel: z.string().min(1).optional(),
})
export type SetModel = z.infer<typeof setModelSchema>

export const setThinkingSchema = z.object({
  level: z.string(),
})
export type SetThinking = z.infer<typeof setThinkingSchema>

export const sessionListOptionsSchema = z
  .object({
    query: z.string().max(500).optional(),
    sortBy: z.enum(['created', 'updated']).optional(),
    groupBy: z.enum(['workspace', 'time']).optional(),
    showRecent: z.boolean().optional(),
    recentDays: z.number().int().positive().max(365).optional(),
    workspacePath: z.string().min(1).optional(),
    limit: z.number().int().positive().max(500).optional(),
    offset: z.number().int().nonnegative().max(100_000).optional(),
  })
  .optional()
  .default({})
export type SessionListOptions = z.infer<typeof sessionListOptionsSchema>

export const openSessionSchema = z.object({
  path: z.string().min(1),
})
export type OpenSession = z.infer<typeof openSessionSchema>

/**
 * Sub-session task id validation: must be a single relative path segment.
 * Catches path-traversal attempts (`../`, `..\\`, NUL) and absolute paths
 * before they reach `fs.readdirSync`. The actual pi-task ID format
 * (`xxxxxxxx-xxxx`, lowercase alphanumeric) is a subset of this.
 */
const SAFE_TASK_ID = /^[A-Za-z0-9._-]{1,80}$/

export const resolveSubSessionPathSchema = z.object({
  cwd: z.string().min(1),
  taskId: z.string().regex(SAFE_TASK_ID, 'invalid taskId'),
})
export type ResolveSubSessionPath = z.infer<typeof resolveSubSessionPathSchema>

export const readTaskSessionHistorySchema = z.object({
  cwd: z.string().min(1),
})
export type ReadTaskSessionHistory = z.infer<typeof readTaskSessionHistorySchema>

export const newSessionSchema = z
  .object({
    cwd: z.string().min(1).optional(),
    mode: z.enum(['local', 'worktree']).optional().default('local'),
    baseBranch: z.string().min(1).optional(),
  })
  .optional()
  .default({})
export type NewSession = z.infer<typeof newSessionSchema>

export const sessionStatsSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  cost: z.number(),
  contextUsagePercent: z.number().nullable(),
  /** Tokens currently in the context window (current sub-session, not cumulative). */
  contextTokens: z.number().nullable(),
  /** Context window size in tokens. */
  contextWindow: z.number().nullable(),
  sessionFile: z.string().nullable(),
  sessionId: z.string().nullable(),
  isStreaming: z.boolean(),
  cacheHitRate: z.number().nullable().optional(),
  turns: z.number().optional(),
  toolCalls: z.number().optional(),
  toolCallsPerTurn: z.number().nullable().optional(),
  subagentTokens: z.number().optional(),
  subagentCost: z.number().optional(),
  subagentCount: z.number().optional(),
  systemPromptChars: z.number().nullable().optional(),
  systemSections: z.record(z.string(), z.number()).optional(),
  declaredToolCount: z.number().nullable().optional(),
})
export type SessionStats = z.infer<typeof sessionStatsSchema>

export const sessionListItemSchema = z.object({
  path: z.string(),
  id: z.string(),
  cwd: z.string(),
  workspacePath: z.string(),
  workspaceName: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messageCount: z.number(),
  firstMessage: z.string(),
  parentSessionPath: z.string().nullable(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  cost: z.number(),
  entryCount: z.number(),
  branchCount: z.number(),
  lastModel: z.string(),
  /** Branch of the isolated git worktree this session runs in (session_worktrees), if any. */
  worktreeBranch: z.string().nullable().optional(),
  active: z.boolean(),
})
export type SessionListItem = z.infer<typeof sessionListItemSchema>

// ─── SESSION_READY payload ───────────────────────────────────────────────────

export const sessionReadySchema = z.object({
  cwd: z.string(),
  sessionFile: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionName: z.string().nullable(),
  model: modelInfoSchema.nullable(),
  thinkingLevel: z.string().nullable(),
  runtime: z.enum(['sdk', 'durable']).optional(),
  isSubSession: z.boolean().optional(),
  rootCwd: z.string().nullable().optional(),
  worktreeBranch: z.string().nullable().optional(),
  parentSessionPath: z.string().nullable().optional(),
  parentSessionTitle: z.string().nullable().optional(),
  parentSessionAvailable: z.boolean().optional(),
  parentSessionArchived: z.boolean().optional(),
  notice: z.string().nullable().optional(),
})
export type SessionReady = z.infer<typeof sessionReadySchema>

// ─── Session name & metadata ─────────────────────────────────────────────────

export const setSessionNameSchema = z.object({
  name: z.string().min(1).max(200),
})
export type SetSessionName = z.infer<typeof setSessionNameSchema>

export const compactSessionSchema = z
  .object({
    customInstructions: z.string().min(1).max(2_000).optional(),
  })
  .optional()
  .default({})
export type CompactSession = z.infer<typeof compactSessionSchema>

export const sessionInfoSchema = z.object({
  sessionFile: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionName: z.string().nullable(),
  model: z
    .object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      reasoning: z.boolean(),
      contextWindow: z.number(),
    })
    .nullable(),
  thinkingLevel: z.string().nullable(),
  messageCount: z.number().int().nonnegative(),
  contextUsagePercent: z.number().nullable(),
  contextTokens: z.number().nullable(),
  contextWindow: z.number().nullable(),
})
export type SessionInfo = z.infer<typeof sessionInfoSchema>
