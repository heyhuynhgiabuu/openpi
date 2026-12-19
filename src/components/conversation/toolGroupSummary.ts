import type { ToolCard } from '../../types/session'

type ToolBucket = 'explore' | 'shell' | 'edit' | 'web' | 'subagent' | 'other'

const EXPLORE_TOOLS = new Set(['read', 'find', 'grep', 'glob', 'ls', 'list_dir'])
const SHELL_TOOLS = new Set(['bash', 'sh', 'computer_bash', 'run_command'])
const EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'patch', 'apply_patch'])
const WEB_TOOLS = new Set(['web_fetch', 'web_search'])

function bucketForTool(toolName: string): ToolBucket {
  if (EXPLORE_TOOLS.has(toolName)) return 'explore'
  if (SHELL_TOOLS.has(toolName)) return 'shell'
  if (EDIT_TOOLS.has(toolName)) return 'edit'
  if (WEB_TOOLS.has(toolName)) return 'web'
  if (toolName === 'task' || toolName === 'subagent' || toolName.startsWith('subagent_')) {
    return 'subagent'
  }
  return 'other'
}

function activePhrase(bucket: ToolBucket): string {
  switch (bucket) {
    case 'explore':
      return 'Exploring files'
    case 'shell':
      return 'Running commands'
    case 'edit':
      return 'Editing files'
    case 'web':
      return 'Searching the web'
    case 'subagent':
      return 'Running subagents'
    case 'other':
      return 'Using tools'
    default: {
      const exhaustive: never = bucket
      return exhaustive
    }
  }
}

function donePhrase(bucket: ToolBucket): string {
  switch (bucket) {
    case 'explore':
      return 'explored files'
    case 'shell':
      return 'ran commands'
    case 'edit':
      return 'edited files'
    case 'web':
      return 'searched the web'
    case 'subagent':
      return 'ran subagents'
    case 'other':
      return 'used tools'
    default: {
      const exhaustive: never = bucket
      return exhaustive
    }
  }
}

function capitalize(text: string): string {
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text
}

export function formatToolGroupSummary(
  cards: readonly ToolCard[],
  opts: { hasRunning: boolean; failedCount: number }
): string {
  if (opts.hasRunning) {
    const runningCards = cards.filter((card) => card.streaming)
    const sample = runningCards.length > 0 ? runningCards : cards
    const activeBuckets = new Set(sample.map((card) => bucketForTool(card.toolName)))
    if (activeBuckets.size === 1) {
      const [only] = [...activeBuckets]
      return `${activePhrase(only)}…`
    }
    return `Working on ${cards.length} tools…`
  }

  const seen = new Set<ToolBucket>()
  const ordered: ToolBucket[] = []
  for (const card of cards) {
    const bucket = bucketForTool(card.toolName)
    if (!seen.has(bucket)) {
      seen.add(bucket)
      ordered.push(bucket)
    }
  }
  const base = capitalize(ordered.map(donePhrase).join(', ')) || `Used ${cards.length} tools`
  return opts.failedCount > 0 ? `${base} · ${opts.failedCount} failed` : base
}
