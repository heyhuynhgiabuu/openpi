import type { SessionHistoryMessage } from '../../lib/ipc'
import type { ToolCard } from '../../types/session'

export type ChecklistStepStatus = 'done' | 'in_progress' | 'pending' | 'failed' | 'skipped'

export interface ChecklistStep {
  title: string
  status: ChecklistStepStatus
}

export interface ChecklistSnapshot {
  items: ChecklistStep[]
  explanation?: string
  doneCount: number
  totalCount: number
  hasInProgress: boolean
  hasFailed: boolean
  allDone: boolean
  sourceTool: string
  toolCallId: string
}

const CHECKLIST_TOOL_NAMES = new Set(['update_plan', 'update_steps', 'todowrite', 'todo_write'])
const ARRAY_KEYS = ['steps', 'plan', 'todos', 'items'] as const
const LABEL_KEYS = ['title', 'step', 'content', 'text', 'label', 'description'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normalizeStatus(record: Record<string, unknown>): ChecklistStepStatus {
  const raw = readString(record, 'status')
  if (raw) {
    const token = raw.toLowerCase().replace(/[\s-]+/g, '_')
    if (token === 'completed' || token === 'complete' || token === 'done') return 'done'
    if (token === 'in_progress' || token === 'running' || token === 'active') return 'in_progress'
    if (token === 'failed' || token === 'error') return 'failed'
    if (token === 'skipped' || token === 'cancelled' || token === 'canceled') return 'skipped'
    return 'pending'
  }
  if (record.completed === true || record.done === true) return 'done'
  return 'pending'
}

function extractItemLabel(record: Record<string, unknown>): string | null {
  for (const key of LABEL_KEYS) {
    const label = readString(record, key)
    if (label) return label
  }
  return null
}

export function parseChecklistArgs(
  args: Record<string, unknown>
): { items: ChecklistStep[]; explanation?: string } | null {
  let rawItems: unknown[] | null = null
  for (const key of ARRAY_KEYS) {
    const candidate = args[key]
    if (Array.isArray(candidate)) {
      rawItems = candidate
      break
    }
  }
  if (!rawItems) return null

  const items: ChecklistStep[] = []
  for (const entry of rawItems) {
    if (!isRecord(entry)) continue
    const title = extractItemLabel(entry)
    if (!title) continue
    items.push({ title, status: normalizeStatus(entry) })
  }
  if (items.length === 0) return null

  const explanation = readString(args, 'explanation') ?? undefined
  return explanation ? { items, explanation } : { items }
}

export function isChecklistToolName(toolName: string): boolean {
  return CHECKLIST_TOOL_NAMES.has(toolName.toLowerCase())
}

export function isChecklistToolCard(card: ToolCard): boolean {
  if (card.isError || !isChecklistToolName(card.toolName)) return false
  return card.streaming || parseChecklistArgs(card.args) !== null
}

export function extractLatestChecklist(
  messages: readonly SessionHistoryMessage[]
): ChecklistSnapshot | null {
  let latest: ChecklistSnapshot | null = null
  for (const msg of messages) {
    for (const card of msg.toolCards) {
      if (card.isError || !isChecklistToolName(card.toolName)) continue
      const parsed = parseChecklistArgs(card.args)
      if (!parsed) continue
      const { items, explanation } = parsed
      let doneCount = 0
      let hasInProgress = false
      let hasFailed = false
      let allDone = true
      for (const item of items) {
        if (item.status === 'done') doneCount += 1
        if (item.status === 'in_progress') hasInProgress = true
        if (item.status === 'failed') hasFailed = true
        if (item.status !== 'done' && item.status !== 'skipped') allDone = false
      }
      const snapshot: ChecklistSnapshot = {
        items,
        doneCount,
        totalCount: items.length,
        hasInProgress,
        hasFailed,
        allDone,
        sourceTool: card.toolName,
        toolCallId: card.toolCallId,
      }
      if (explanation) snapshot.explanation = explanation
      latest = snapshot
    }
  }
  return latest
}
