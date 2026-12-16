import type { OpenPiConversationEntry } from '../../../src/lib/ipc/conversationView'
import { summarizeTaskPreview } from './subagentForeground'

/** Bounded tool-call / tool-result hints extracted from the already-loaded entries window. */
export interface EntryToolHint {
  preset?: string
  taskPreview?: string
  isError: boolean
  timestamp: number
  entryId: number
  status?: string
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function readStr(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  const val = obj?.[key]
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined
}

function readPositiveInt(
  obj: Record<string, unknown> | undefined,
  key: string
): number | undefined {
  const val = obj?.[key]
  return typeof val === 'number' && Number.isSafeInteger(val) && val > 0 ? val : undefined
}

function isForegroundToolName(name: string | undefined): boolean {
  return name === 'subagent' || name === 'subagent_run'
}

export function indexForegroundEntryHints(
  entries: readonly OpenPiConversationEntry[] | undefined
): Map<number, EntryToolHint> {
  const byConv = new Map<number, EntryToolHint>()
  if (!entries || entries.length === 0) return byConv

  const callArgsById = new Map<string, { preset?: string; taskPreview?: string }>()
  for (const entry of entries) {
    if (entry.role !== 'assistant' || !Array.isArray(entry.content)) continue
    for (const block of entry.content) {
      const rec = asRecord(block)
      if (!rec || rec.type !== 'toolCall') continue
      if (!isForegroundToolName(readStr(rec, 'name'))) continue
      const callId = readStr(rec, 'id')
      if (!callId) continue
      const args = asRecord(rec.arguments)
      const preset = readStr(args, 'preset')
      const rawTask = readStr(args, 'task')
      const parsed: { preset?: string; taskPreview?: string } = {}
      if (preset !== undefined) parsed.preset = preset
      if (rawTask !== undefined) parsed.taskPreview = summarizeTaskPreview(rawTask)
      callArgsById.set(callId, parsed)
    }
  }

  for (const entry of entries) {
    if (entry.role !== 'toolResult' || !isForegroundToolName(entry.toolName)) continue
    const details = asRecord(entry.details)
    const convId = readPositiveInt(details, 'conversationId')
    if (convId === undefined) continue
    const callArgs = entry.toolCallId ? callArgsById.get(entry.toolCallId) : undefined
    const preset = readStr(details, 'preset') ?? callArgs?.preset
    const rawTask = readStr(details, 'task')
    const taskPreview =
      (rawTask !== undefined ? summarizeTaskPreview(rawTask) : undefined) ?? callArgs?.taskPreview
    const status = readStr(details, 'status')
    const hint: EntryToolHint = {
      isError: Boolean(entry.isError),
      timestamp: entry.timestamp,
      entryId: entry.id,
    }
    if (preset !== undefined) hint.preset = preset
    if (taskPreview !== undefined) hint.taskPreview = taskPreview
    if (status !== undefined) hint.status = status
    byConv.set(convId, hint)
  }
  return byConv
}
