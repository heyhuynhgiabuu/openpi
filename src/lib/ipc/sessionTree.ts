import { z } from 'zod'

export const forkSessionSchema = z
  .object({
    entryId: z.string().min(1).optional(),
  })
  .optional()
  .default({})
export type ForkSession = z.infer<typeof forkSessionSchema>

/**
 * Move the session leaf to an entry in the same session file (Pi's tree
 * navigation). Unlike fork, no new session file is created and the abandoned
 * branch stays in the JSONL.
 */
export const navigateSessionTreeRequestSchema = z.object({
  path: z.string().min(1),
  entryId: z.string().min(1),
})
export type NavigateSessionTreeRequest = z.infer<typeof navigateSessionTreeRequestSchema>

export const navigateSessionTreeResultSchema = z.object({
  cancelled: z.boolean(),
  leafId: z.string().nullable(),
  /** Text of the target user message, so the composer can offer it for editing. */
  editorText: z.string().optional(),
})
export type NavigateSessionTreeResult = z.infer<typeof navigateSessionTreeResultSchema>

// ─── Session tree ────────────────────────────────────────────────────────────

export const TREE_ENTRY_TYPES = [
  'message',
  'compaction',
  'branch_summary',
  'label',
  'model_change',
  'session_info',
  'thinking_level_change',
] as const
export type TreeEntryType = (typeof TREE_ENTRY_TYPES)[number]

/** A single node in the session tree — maps to one JSONL entry (minus session header). */
export const treeEntryNodeSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  type: z.enum(TREE_ENTRY_TYPES),
  timestamp: z.string(),
  /** Human-readable one-line summary for display in the tree view. */
  summary: z.string().optional(),
  /** Compaction: tokens freed. */
  tokensBefore: z.number().optional(),
  /** Compaction: why it triggered. */
  compactionReason: z.string().optional(),
  /** Label: the entry this label is attached to. */
  targetId: z.string().optional(),
  /** Message: user/assistant. */
  role: z.enum(['user', 'assistant']).optional(),
  /** Message: first ~80 chars of content. */
  contentPreview: z.string().optional(),
  /** Model change: the model id. */
  modelId: z.string().optional(),
  /** Session info: display name. */
  name: z.string().optional(),
})
export type TreeEntryNode = z.infer<typeof treeEntryNodeSchema>

/** Metadata about a branching point in the session tree. */
export const forkPointSchema = z.object({
  entryId: z.string(),
  /** Leaf IDs of all child branches from this fork point. */
  childLeaves: z.array(z.string()),
  branchCount: z.number().int(),
})
export type ForkPoint = z.infer<typeof forkPointSchema>

/** One branch = a linear path from root entry to a leaf entry. */
export const branchSchema = z.object({
  leafId: z.string(),
  /** Entries ordered from root to leaf. */
  nodes: z.array(treeEntryNodeSchema),
})
export type Branch = z.infer<typeof branchSchema>

export const sessionTreeRequestSchema = z.object({
  path: z.string().min(1),
  /** Mark this entry as the current leaf instead of the file's last entry. */
  leafId: z.string().min(1).optional(),
})
export type SessionTreeRequest = z.infer<typeof sessionTreeRequestSchema>

export const sessionTreeResponseSchema = z.object({
  sessionPath: z.string(),
  branches: z.array(branchSchema),
  forkPoints: z.array(forkPointSchema),
  activeLeafId: z.string().nullable(),
})
export type SessionTreeResponse = z.infer<typeof sessionTreeResponseSchema>

// ─── Trajectory ledger ──────────────────────────────────────────────────────

/** One row of the trajectory ledger: the branch the session is on, in
 * conversation order, with the indexer's per-entry metrics. `entryId` links
 * back to the conversation and the session map. */
export const trajectoryRowSchema = z.object({
  entryId: z.string(),
  parentId: z.string().nullable(),
  type: z.enum(TREE_ENTRY_TYPES),
  role: z.enum(['user', 'assistant']).nullable(),
  timestamp: z.string(),
  preview: z.string(),
  /** Compaction only: tokens freed from context. */
  freedTokens: z.number().int().nullable(),
  /** Messages can jump to the conversation; metadata rows cannot. */
  navigable: z.boolean(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cacheReadTokens: z.number().int(),
  cacheWriteTokens: z.number().int(),
  totalTokens: z.number().int(),
  durationMs: z.number(),
  cost: z.number(),
})
export type TrajectoryRow = z.infer<typeof trajectoryRowSchema>

export const sessionTrajectoryResponseSchema = z.object({
  sessionPath: z.string(),
  activeLeafId: z.string().nullable(),
  rows: z.array(trajectoryRowSchema),
})
export type SessionTrajectoryResponse = z.infer<typeof sessionTrajectoryResponseSchema>
