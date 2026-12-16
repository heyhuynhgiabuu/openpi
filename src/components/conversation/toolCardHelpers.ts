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

export function isImagePath(p: string): boolean {
  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'svg', 'avif'])
  return IMAGE_EXTS.has(p.split('.').pop()?.toLowerCase() ?? '')
}
