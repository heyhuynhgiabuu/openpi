import { z } from 'zod'

export const activityStatusSchema = z.enum([
  'needs_input',
  'error',
  'running',
  'compacting',
  'unreviewed',
  'idle',
])
export type ActivityStatus = z.infer<typeof activityStatusSchema>

export const activityEntrySchema = z.object({
  sessionPath: z.string(),
  conversationId: z.number().int(),
  title: z.string().max(200),
  status: activityStatusSchema,
  reason: z.string().max(200).optional(),
  /** Legacy display label retained so older activity payloads remain valid. */
  workspaceLabel: z.string().max(200).optional(),
  /** Canonical local path or ssh:// workspace key for renderer-side labels and SSH affordances. */
  workspacePath: z.string().optional(),
  since: z.number(),
})
export type ActivityEntry = z.infer<typeof activityEntrySchema>

export const activitySnapshotSchema = z.array(activityEntrySchema)

/** Display/notification priority, high → low. */
export const ACTIVITY_STATUS_RANK: Readonly<Record<ActivityStatus, number>> = {
  needs_input: 0,
  error: 1,
  running: 2,
  compacting: 3,
  unreviewed: 4,
  idle: 5,
}

/** Statuses that surface in Needs attention and trigger a background notification. */
export const NOTABLE_ACTIVITY_STATUSES: ReadonlySet<ActivityStatus> = new Set([
  'needs_input',
  'error',
  'unreviewed',
])
