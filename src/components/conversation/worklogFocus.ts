import { capitalizeSubagentName, summarizeSubagentTask } from '../../lib/subagentDisplay'
import type { ToolCard } from '../../types/session'
import { extractCommand, extractFilePath, summarizeShellCommand } from './toolCardHelpers'
import { isSubagentToolName } from './ToolCardView'
import { formatMcpToolName, formatWebUrl } from './webToolHelpers'
import type { Segment } from './worklogChunks'

const EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'patch', 'apply_patch'])
const SHELL_TOOLS = new Set(['bash', 'sh', 'computer_bash', 'run_command'])

function basename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.split('/').pop() || filePath
}

function readStr(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  const v = obj?.[key]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function clipText(text: string, maxLen = 32): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text
}

function focusForCard(card: ToolCard): string {
  if (card.toolName === 'read') {
    const p = extractFilePath(card)
    return p ? `Reading ${basename(p)}` : 'Reading file'
  }
  if (EDIT_TOOLS.has(card.toolName)) {
    const p = extractFilePath(card)
    return p ? `Editing ${basename(p)}` : 'Editing file'
  }
  if (SHELL_TOOLS.has(card.toolName)) {
    const cmd = summarizeShellCommand(extractCommand(card), 36).summary
    return cmd ? `Running ${cmd}` : 'Running command'
  }
  if (card.toolName === 'web_search') {
    const query = readStr(card.args, 'query')
    return query ? `Searching "${clipText(query)}"` : 'Searching the web'
  }
  if (card.toolName === 'web_fetch') {
    const url = readStr(card.args, 'url')
    return url ? `Fetching ${clipText(formatWebUrl(url, 36).host, 36)}` : 'Fetching page'
  }
  if (card.toolName === 'grep') {
    const pattern = readStr(card.args, 'pattern') ?? readStr(card.args, 'query')
    return pattern ? `Searching "${clipText(pattern)}"` : 'Searching files'
  }
  if (card.toolName === 'find' || card.toolName === 'glob') {
    const pattern = readStr(card.args, 'pattern') ?? readStr(card.args, 'name')
    return pattern ? `Finding ${clipText(pattern)}` : 'Finding files'
  }
  if (card.toolName === 'ls' || card.toolName === 'list_dir') {
    const p = extractFilePath(card)?.trim()
    return p ? `Listing ${basename(p)}` : 'Listing files'
  }
  if (card.toolName === 'codemode') return 'Running codemode'
  if (card.toolName === 'ask_question') return 'Asking question'
  if (card.toolName.startsWith('browser_')) return 'Using browser'
  if (isSubagentToolName(card.toolName)) {
    const raw =
      readStr(card.details, 'title') ??
      readStr(card.args, 'title') ??
      readStr(card.details, 'name') ??
      readStr(card.args, 'name') ??
      summarizeSubagentTask(readStr(card.args, 'task') ?? '') ??
      readStr(card.details, 'preset') ??
      readStr(card.args, 'preset')
    return raw ? `Running ${capitalizeSubagentName(raw)}` : 'Running subagent'
  }
  const mcp = formatMcpToolName(card.toolName)
  if (mcp) return `Running ${mcp.server} / ${mcp.tool}`
  return `Running ${card.toolName}`
}

/**
 * Derives a live Antigravity-style focus header for an active streaming `TurnWorklog`
 * (e.g. `Reading subagents.ts`, `Editing ReviewPane.tsx`, `Preparing tool calls (2)`).
 */
export function deriveWorklogFocus(segments: readonly Segment[], preparingToolCount = 0): string {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i]
    if (!seg || seg.kind !== 'rail') continue
    for (let j = seg.cards.length - 1; j >= 0; j -= 1) {
      const card = seg.cards[j]
      if (card?.streaming) return focusForCard(card)
    }
  }
  if (preparingToolCount > 0) {
    return preparingToolCount === 1
      ? 'Preparing tool call'
      : `Preparing tool calls (${preparingToolCount})`
  }
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i]
    if (seg?.kind === 'thinking' && seg.streaming) return 'Thinking'
  }
  if (segments.length > 0 && segments.every((seg) => seg.kind === 'thinking')) {
    return 'Thinking…'
  }
  return 'Working…'
}
