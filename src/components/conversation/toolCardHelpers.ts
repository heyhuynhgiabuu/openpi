import type { ToolCard } from '../../types/session'

export interface EditPair {
  old: string
  new: string
}

export const MAX_CMD = 72

export function extractFilePath(card: ToolCard): string | null {
  const p = card.args.path ?? card.args.file_path
  return typeof p === 'string' ? p : null
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export function extractReadLineRange(card: ToolCard): string | null {
  const startLine = positiveInt(card.args.startLine ?? card.args.start_line)
  const endLine = positiveInt(card.args.endLine ?? card.args.end_line)
  if (startLine !== null && endLine !== null && endLine >= startLine) {
    return `#L${startLine}-${endLine}`
  }
  const offset = positiveInt(card.args.offset)
  const limit = positiveInt(card.args.limit)
  if (offset !== null && limit !== null) {
    return `#L${offset}-${offset + limit - 1}`
  }
  if (offset !== null) return `#L${offset}+`
  if (limit !== null) return `#L1-${limit}`
  return null
}

export function extractCommand(card: ToolCard): string {
  if (typeof card.args.command === 'string') return card.args.command
  if (typeof card.args.path === 'string') return card.args.path
  if (card.toolName === 'task' && typeof card.args.description === 'string')
    return card.args.description
  if (card.toolName === 'task' && typeof card.args.agent_type === 'string')
    return String(card.args.agent_type)
  if (card.toolName === 'exit_plan_mode') return 'Hand off to Executor'
  if (card.toolName === 'enter_plan_mode') {
    const reason = typeof card.args.reason === 'string' ? card.args.reason.trim() : ''
    return reason || 'Return to Planner'
  }
  if (card.toolName === 'web_fetch' && typeof card.args.url === 'string') return card.args.url
  if (card.toolName === 'web_search' && typeof card.args.query === 'string') return card.args.query
  if (card.toolName === 'ask_question') {
    const summary =
      card.details && typeof card.details.summary === 'string' ? card.details.summary : ''
    if (summary) return summary
    const count = Array.isArray(card.args.questions) ? card.args.questions.length : 1
    return count === 1 ? 'Asking 1 question' : `Asking ${count} questions`
  }
  return card.toolName
}

const LEADING_CD_RE = /^cd\s+\S+\s*(?:&&|;)\s*/

export function summarizeShellCommand(
  raw: string,
  maxLen = MAX_CMD
): { summary: string; condensed: boolean } {
  const trimmed = raw.trim()
  if (!trimmed) return { summary: '', condensed: false }
  const firstLine =
    trimmed
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() ?? trimmed
  const stripped = firstLine.replace(LEADING_CD_RE, '') || firstLine
  const normalized = stripped.replace(/\s+/g, ' ')
  const truncated = normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized
  const condensed = trimmed.includes('\n') || trimmed.length > maxLen || truncated !== trimmed
  return { summary: truncated, condensed }
}

export function extractEditPairs(card: ToolCard): EditPair[] {
  // Pi SDK edit tool: args.edits = Array<{ oldText, newText }>
  const edits = Array.isArray(card.args.edits) ? card.args.edits : []
  if (edits.length > 0) {
    return edits
      .map((e: Record<string, unknown>) => ({
        old: String(e.oldText ?? ''),
        new: String(String(e.newText ?? '')),
      }))
      .filter((p: EditPair) => p.old || p.new)
  }

  // Legacy multiedit format: args.patches = Array<{ old, new }>
  const patches = Array.isArray(card.args.patches) ? card.args.patches : []
  if (patches.length > 0) {
    return patches
      .map((p: Record<string, unknown>) => ({
        old: String(p.old ?? ''),
        new: String(String(p.new ?? p.new_str ?? '')),
      }))
      .filter((p: EditPair) => p.old || p.new)
  }

  // Fallback: args has old/new directly (unstructured)
  const singleOld = String(card.args.old ?? card.args.old_str ?? '')
  const singleNew = String(card.args.new ?? card.args.new_str ?? '')
  return singleOld || singleNew ? [{ old: singleOld, new: singleNew }] : []
}

export function extractWriteLines(card: ToolCard): string[] {
  const content = card.args.content
  if (typeof content === 'string') return content.split('\n')
  return []
}

export interface ToolDiffStats {
  added: number
  removed: number
  created: boolean
}

function countUnifiedDiffLines(raw: string): { added: number; removed: number } {
  const hasHunks = /^@@ /m.test(raw)
  let inHunk = !hasHunks
  let added = 0
  let removed = 0
  for (const line of raw.split('\n')) {
    if (hasHunks && line.startsWith('@@ ')) {
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (!hasHunks && (line.startsWith('+++ ') || line.startsWith('--- '))) continue
    if (line.startsWith('+')) added += 1
    else if (line.startsWith('-')) removed += 1
  }
  return { added, removed }
}

/**
 * Extracts accurate `+N -M` line counts and created/edited state for file mutation tools:
 * 1. Explicit numeric `details.added`/`details.removed` (+ `details.created`) from wrapped `write`.
 * 2. Unified diff in `details.patch` or `details.diff` from `pi-durable`'s `createEditTool`.
 * 3. Fallback to `args.edits` / `args.content` for legacy transcripts without `details`.
 */
export function extractDiffStats(card: ToolCard): ToolDiffStats {
  const details = card.details
  const created = details?.created === true
  if (
    typeof details?.added === 'number' &&
    Number.isFinite(details.added) &&
    typeof details?.removed === 'number' &&
    Number.isFinite(details.removed)
  ) {
    return {
      added: Math.max(0, Math.trunc(details.added)),
      removed: Math.max(0, Math.trunc(details.removed)),
      created,
    }
  }
  const patch = typeof details?.patch === 'string' ? details.patch : undefined
  if (patch) {
    const counts = countUnifiedDiffLines(patch)
    return { ...counts, created }
  }
  const diff = typeof details?.diff === 'string' ? details.diff : undefined
  if (diff) {
    const counts = countUnifiedDiffLines(diff)
    return { ...counts, created }
  }
  if (card.toolName === 'write') {
    if (details?.created === false) return { added: 0, removed: 0, created: false }
    return { added: extractWriteLines(card).length, removed: 0, created: true }
  }
  const pairs = extractEditPairs(card)
  let added = 0
  let removed = 0
  for (const pair of pairs) {
    if (pair.new) added += pair.new.split('\n').length
    if (pair.old) removed += pair.old.split('\n').length
  }
  return { added, removed, created: false }
}

export function isImagePath(p: string): boolean {
  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'svg', 'avif'])
  return IMAGE_EXTS.has(p.split('.').pop()?.toLowerCase() ?? '')
}
