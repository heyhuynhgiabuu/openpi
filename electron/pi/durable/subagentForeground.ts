import type { ConversationId, TaskId, Tx } from '@earendil-works/pi-durable'
import { SubagentRegistryDoc } from './subagentControl'

/**
 * Durable foreground `subagent` run metadata stored inside `SubagentRegistryDoc.foregroundRuns`.
 * Uses `type` (not `interface`) for `defineDoc<T extends JsonObject>` compatibility.
 */
export type ForegroundSubagentStatus = 'running' | 'completed' | 'failed' | 'aborted'

export type ForegroundSubagentEntry = {
  taskId: TaskId
  conversationId: ConversationId
  preset: string | null
  taskPreview: string
  status: ForegroundSubagentStatus
  startedAt: number
  completedAt?: number
  failure?: string
}

export const MAX_FOREGROUND_RUNS = 50
const MAX_TASK_PREVIEW_CHARS = 140

export function summarizeTaskPreview(task: string): string {
  const firstLine =
    task
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  if (firstLine.length <= MAX_TASK_PREVIEW_CHARS) return firstLine
  return `${firstLine.slice(0, MAX_TASK_PREVIEW_CHARS - 1).trimEnd()}…`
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

export async function recordForegroundRunSettled(
  tx: Tx,
  parentConversationId: ConversationId,
  taskId: TaskId,
  update: {
    status: Exclude<ForegroundSubagentStatus, 'running'>
    completedAt: number
    failure?: string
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
  pruneForegroundRuns(runs)
}
