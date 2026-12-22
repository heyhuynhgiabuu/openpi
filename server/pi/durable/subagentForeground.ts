import type { ConversationId, TaskId, Tx } from '@earendil-works/pi-durable'
import { SubagentRegistryDoc } from './subagentControl'
import type { FailoverTrailEntry } from './subagentFailover'

/**
 * Durable foreground `subagent` run metadata stored inside `SubagentRegistryDoc.foregroundRuns`.
 * Uses `type` (not `interface`) for `defineDoc<T extends JsonObject>` compatibility.
 */
export type ForegroundSubagentStatus = 'running' | 'completed' | 'failed' | 'aborted'

export type ForegroundSubagentEntry = {
  taskId: TaskId
  conversationId: ConversationId
  title?: string
  preset: string | null
  taskPreview: string
  status: ForegroundSubagentStatus
  startedAt: number
  completedAt?: number
  failure?: string
  model?: string
  thinkingLevel?: string
  failoverTrail?: FailoverTrailEntry[]
}

export const MAX_FOREGROUND_RUNS = 50
const MAX_TASK_PREVIEW_CHARS = 140
const MAX_SUBAGENT_TITLE_CHARS = 60

function clipFirstLine(raw: string, maxChars: number): string {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  if (firstLine.length <= maxChars) return firstLine
  return `${firstLine.slice(0, maxChars - 1).trimEnd()}…`
}

export function normalizeSubagentTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const clipped = clipFirstLine(raw, MAX_SUBAGENT_TITLE_CHARS)
  return clipped || undefined
}

export function summarizeTaskPreview(task: string): string {
  return clipFirstLine(task, MAX_TASK_PREVIEW_CHARS)
}

function pruneForegroundRuns(
  runs: Record<string, ForegroundSubagentEntry>,
  keepKey?: string
): void {
  const keys = Object.keys(runs)
  if (keys.length <= MAX_FOREGROUND_RUNS) return
  const byAge = (a: string, b: string) => {
    const ra = runs[a]
    const rb = runs[b]
    const ta = ra?.completedAt ?? ra?.startedAt ?? 0
    const tb = rb?.completedAt ?? rb?.startedAt ?? 0
    return ta - tb || Number(ra?.taskId ?? 0) - Number(rb?.taskId ?? 0)
  }
  const terminal = keys
    .filter((key) => key !== keepKey && runs[key]?.status !== 'running')
    .sort(byAge)
  let excess = keys.length - MAX_FOREGROUND_RUNS
  for (const key of terminal) {
    if (excess <= 0) break
    delete runs[key]
    excess -= 1
  }
  if (excess <= 0) return
  const staleRunning = Object.keys(runs)
    .filter((key) => key !== keepKey)
    .sort(byAge)
  for (const key of staleRunning) {
    if (excess <= 0) break
    delete runs[key]
    excess -= 1
  }
}

export async function recordForegroundRunStart(
  tx: Tx,
  parentConversationId: ConversationId,
  entry: ForegroundSubagentEntry
): Promise<void> {
  const doc = await tx.doc(SubagentRegistryDoc, parentConversationId)
  const runs = doc.foregroundRuns ?? (doc.foregroundRuns = {})
  const key = String(entry.taskId)
  const existing = runs[key]
  if (existing && existing.conversationId === entry.conversationId) return
  runs[key] = entry
  pruneForegroundRuns(runs, key)
}

export async function recordForegroundRunModelUpdate(
  tx: Tx,
  parentConversationId: ConversationId,
  taskId: TaskId,
  update: {
    model?: string
    thinkingLevel?: string
    failoverTrail?: FailoverTrailEntry[]
  }
): Promise<void> {
  const doc = await tx.doc(SubagentRegistryDoc, parentConversationId)
  const existing = doc.foregroundRuns?.[String(taskId)]
  if (!existing) return
  if (update.model !== undefined) existing.model = update.model
  if (update.thinkingLevel !== undefined) existing.thinkingLevel = update.thinkingLevel
  if (update.failoverTrail && update.failoverTrail.length > 0) {
    existing.failoverTrail = update.failoverTrail.map((item) => ({ ...item }))
  }
}

export async function recordForegroundRunSettled(
  tx: Tx,
  parentConversationId: ConversationId,
  taskId: TaskId,
  update: {
    status: Exclude<ForegroundSubagentStatus, 'running'>
    completedAt: number
    failure?: string
    model?: string
    thinkingLevel?: string
    failoverTrail?: FailoverTrailEntry[]
  }
): Promise<void> {
  const doc = await tx.doc(SubagentRegistryDoc, parentConversationId)
  const runs = doc.foregroundRuns
  if (!runs) return
  const key = String(taskId)
  const existing = runs[key]
  if (!existing) return
  existing.status = update.status
  existing.completedAt = update.completedAt
  if (update.failure !== undefined) existing.failure = update.failure
  else delete existing.failure
  if (update.model !== undefined) existing.model = update.model
  if (update.thinkingLevel !== undefined) existing.thinkingLevel = update.thinkingLevel
  if (update.failoverTrail && update.failoverTrail.length > 0) {
    existing.failoverTrail = update.failoverTrail.map((item) => ({ ...item }))
  }
  pruneForegroundRuns(runs)
}
