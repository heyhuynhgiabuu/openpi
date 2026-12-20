import {
  isBackgroundHandoff,
  isValidPiTaskId,
  parseTaskDetails,
  taskRunState,
} from '../../lib/taskToolHelpers'
import type { ToolCard } from '../../types/session'
import { extractFilePath } from './toolCardHelpers'
import { isSubagentToolName } from './ToolCardView'
import { formatWorkDuration, type Segment } from './worklogChunks'

export type TaskStatus = 'running' | 'done' | 'error'
export type CardRunState = 'running' | 'error' | 'done'

type SummaryBucket = 'edit' | 'run' | 'webSearch' | 'webFetch' | 'explore' | 'tool' | 'subagent'

const BUCKET_ORDER: readonly SummaryBucket[] = [
  'edit',
  'run',
  'webSearch',
  'webFetch',
  'explore',
  'tool',
  'subagent',
]

const EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'patch', 'apply_patch'])
const SHELL_TOOLS = new Set(['bash', 'sh', 'computer_bash', 'run_command'])
const EXPLORE_TOOLS = new Set(['read', 'find', 'grep', 'glob', 'ls', 'list_dir'])

export function resolveToolCardState(
  card: ToolCard,
  resolveTaskId?: (card: ToolCard) => string | null,
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
): CardRunState {
  if (card.toolName === 'task') {
    const details = parseTaskDetails(card.args, card.details)
    const candidateId = details.task_id ?? resolveTaskId?.(card) ?? null
    const id = candidateId && isValidPiTaskId(candidateId) ? candidateId : null
    return taskRunState({
      isError: card.isError,
      streaming: card.streaming,
      artifact: id ? (resolveTaskStatus?.(id) ?? null) : null,
      handoffWithoutPhase:
        isBackgroundHandoff(details, card.output ?? '', card.streaming) && !details.phase,
    })
  }
  if (card.streaming) return 'running'
  if (card.isError) return 'error'
  return 'done'
}

function classifyBucket(toolName: string): SummaryBucket {
  if (EDIT_TOOLS.has(toolName)) return 'edit'
  if (SHELL_TOOLS.has(toolName)) return 'run'
  if (toolName === 'web_search') return 'webSearch'
  if (toolName === 'web_fetch') return 'webFetch'
  if (EXPLORE_TOOLS.has(toolName)) return 'explore'
  if (toolName === 'task' || isSubagentToolName(toolName)) return 'subagent'
  return 'tool'
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

interface BucketCounts {
  cards: number
  editPaths: Set<string>
  allReads: boolean
}

function leadPhrase(bucket: SummaryBucket, entry: BucketCounts): string {
  switch (bucket) {
    case 'edit': {
      const files = Math.max(1, entry.editPaths.size)
      return `Edited ${plural(files, 'file', 'files')}`
    }
    case 'run':
      return `Ran ${plural(entry.cards, 'command', 'commands')}`
    case 'webSearch':
      return entry.cards === 1 ? 'Searched web' : `${entry.cards} searches`
    case 'webFetch':
      return `Fetched ${plural(entry.cards, 'page', 'pages')}`
    case 'explore':
      return `Explored ${plural(entry.cards, 'file', 'files')}`
    case 'tool':
      return `Used ${plural(entry.cards, 'tool', 'tools')}`
    case 'subagent':
      return `Ran ${plural(entry.cards, 'subagent', 'subagents')}`
    default: {
      const exhaustive: never = bucket
      return exhaustive
    }
  }
}

function secondaryPhrase(bucket: SummaryBucket, entry: BucketCounts): string {
  switch (bucket) {
    case 'edit':
      return plural(entry.cards, 'edit', 'edits')
    case 'run':
      return plural(entry.cards, 'command', 'commands')
    case 'webSearch':
      return plural(entry.cards, 'search', 'searches')
    case 'webFetch':
      return plural(entry.cards, 'fetch', 'fetches')
    case 'explore':
      return entry.allReads
        ? plural(entry.cards, 'read', 'reads')
        : plural(entry.cards, 'lookup', 'lookups')
    case 'tool':
      return plural(entry.cards, 'tool', 'tools')
    case 'subagent':
      return plural(entry.cards, 'subagent', 'subagents')
    default: {
      const exhaustive: never = bucket
      return exhaustive
    }
  }
}

/**
 * Compact OpenCode-style turn activity summary capped at two priority clauses
 * (`edit -> run -> webSearch -> webFetch -> explore -> tool -> subagent`).
 * Error counts are intentionally excluded so `TurnWorklog` can render a dedicated badge.
 */
export function summarizeTurnWorklog(
  segments: readonly Segment[],
  opts: { durationMs: number }
): string {
  const counts = new Map<SummaryBucket, BucketCounts>()
  let totalTools = 0

  for (const seg of segments) {
    if (seg.kind !== 'rail') continue
    for (const card of seg.cards) {
      totalTools += 1
      const bucket = classifyBucket(card.toolName)
      let entry = counts.get(bucket)
      if (!entry) {
        entry = { cards: 0, editPaths: new Set(), allReads: true }
        counts.set(bucket, entry)
      }
      entry.cards += 1
      if (bucket === 'edit') {
        const path = extractFilePath(card)
          ?.trim()
          .replace(/\\/g, '/')
          .replace(/^(?:\.\/)+/, '')
        if (path) entry.editPaths.add(path)
      }
      if (bucket === 'explore' && card.toolName !== 'read') {
        entry.allReads = false
      }
    }
  }

  const dur = opts.durationMs > 0 ? formatWorkDuration(opts.durationMs) : ''
  if (totalTools === 0) {
    return dur ? `Worked for ${dur}` : 'Worked'
  }

  const nonEmpty: Array<[SummaryBucket, BucketCounts]> = []
  for (const bucket of BUCKET_ORDER) {
    const entry = counts.get(bucket)
    if (entry) nonEmpty.push([bucket, entry])
  }

  const first = nonEmpty[0]
  const second = nonEmpty[1]
  let summary: string
  if (first && second && first[0] === 'webSearch' && second[0] === 'webFetch') {
    summary = `${plural(first[1].cards, 'search', 'searches')}, ${plural(second[1].cards, 'fetch', 'fetches')}`
  } else if (first && second) {
    summary = `${leadPhrase(first[0], first[1])}, ${secondaryPhrase(second[0], second[1])}`
  } else if (first) {
    summary = leadPhrase(first[0], first[1])
  } else {
    summary = `Used ${plural(totalTools, 'tool', 'tools')}`
  }

  if (nonEmpty.length > 2) {
    let extra = 0
    for (let i = 2; i < nonEmpty.length; i += 1) {
      extra += nonEmpty[i]?.[1].cards ?? 0
    }
    if (extra > 0) summary = `${summary}, +${extra} more`
  }

  return dur ? `${summary} · ${dur}` : summary
}
