import type { OpenPiSubagentNode } from './ipc'

const MAX_SUMMARY_WORDS = 4
const MAX_SUMMARY_CHARS = 36
const TRAILING_STOP_WORDS = new Set([
  'of',
  'in',
  'on',
  'for',
  'to',
  'with',
  'from',
  'at',
  'by',
  'the',
  'a',
  'an',
  'and',
  'or',
  'as',
  'that',
  'which',
  'using',
  'into',
  'about',
])

const FILLER_PREFIX_RE =
  /^(?:please|can you|could you|help me|i need you to|read-only|readonly|brutally)\s+/i

/**
 * Distill a verbose raw task prompt into a concise 2-4 word Antigravity-style label
 * when neither an explicit `title` nor `name` was provided.
 */
export function summarizeSubagentTask(raw: string): string | undefined {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  if (!firstLine) return undefined

  let text = firstLine
    .replace(/^(?:[#>*-\s]+|\d+[.)]\s+)+/, '')
    .replace(/[*`]+/g, '')
    .replace(/(?:^|(?<=[\s([{"']))_+|_+(?=$|[\s)\]}"'.,:;!?])/g, '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(
      /(?:^|\s)(?:~\/|\/(?:Users|home|var|tmp|opt|etc|Volumes|private|mnt)\/\S+|[A-Za-z]:\\\S+)/g,
      ' '
    )
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\([^)]*$/, ' ')
    .trim()

  text = text.split(/[.!?;,](?:\s|$)|\s+[—–-]\s+|:\s+/)[0]?.trim() ?? ''
  while (FILLER_PREFIX_RE.test(text)) {
    text = text.replace(FILLER_PREFIX_RE, '').trim()
  }
  if (!text) return undefined

  const rawWords = text
    .split(/\s+/)
    .map((word) => word.replace(/^["'([{]+|["')\]}.,:;!?-]+$/g, ''))
    .filter((word) => word.length > 0)
    .map((word) => {
      const slashCount = (word.match(/\//g) ?? []).length
      if (slashCount >= 2 && word.length > 24) {
        return word.slice(word.lastIndexOf('/') + 1) || word
      }
      return word
    })

  const picked: string[] = []
  let len = 0
  for (const word of rawWords) {
    if (picked.length >= MAX_SUMMARY_WORDS) break
    const nextLen = picked.length === 0 ? word.length : len + 1 + word.length
    if (picked.length > 0 && nextLen > MAX_SUMMARY_CHARS) break
    picked.push(word)
    len = nextLen
  }

  while (picked.length > 0) {
    const tail = picked[picked.length - 1]
    if (tail && TRAILING_STOP_WORDS.has(tail.toLowerCase())) {
      picked.pop()
    } else {
      break
    }
  }

  if (picked.length === 0) return undefined
  const joined = picked.join(' ')
  if (joined.length <= MAX_SUMMARY_CHARS) return joined
  return `${joined.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…`
}

/**
 * Capitalize each word in a subagent display name (Title Case) while preserving
 * existing inner capitals (e.g. `OpenPi`, `SQLite`, `PR`, `CSS`) and file/path tokens.
 */
export function capitalizeSubagentName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return trimmed
  const normalized =
    !trimmed.includes(' ') && !trimmed.includes('/') && !trimmed.includes('.')
      ? trimmed.replace(/[_-]+/g, ' ').trim() || trimmed
      : trimmed
  return normalized
    .split(/(\s+)/)
    .map((part) => {
      if (
        !part ||
        /^\s+$/.test(part) ||
        part.includes('/') ||
        part.includes('.') ||
        part.includes('_')
      ) {
        return part
      }
      return part.replace(
        /(^|-)(\p{L})/gu,
        (_m, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`
      )
    })
    .join('')
}

export function isSubagentFailed(node: OpenPiSubagentNode): boolean {
  return node.status === 'failed' || node.status === 'aborted'
}

export function formatSubagentModelBadge(
  model: string | undefined,
  thinkingLevel: string | undefined
): string | undefined {
  if (!model) return undefined
  const idx = model.indexOf('/')
  const shortModel = idx > 0 ? model.slice(idx + 1) : model
  const leaf = shortModel.includes('/')
    ? shortModel.slice(shortModel.lastIndexOf('/') + 1)
    : shortModel
  if (thinkingLevel && thinkingLevel !== 'off') {
    return `${leaf} · ${thinkingLevel}`
  }
  return leaf
}

export function isSubagentWorking(node: OpenPiSubagentNode): boolean {
  if (node.abortRequested) return false
  if (node.childStatus === 'running') return true
  return (
    node.status === 'running' ||
    node.status === 'pending' ||
    node.status === 'waiting' ||
    node.status === 'completing'
  )
}

export function subagentDisplayName(node: OpenPiSubagentNode): string {
  const childId = node.childConversationIds[0]
  const title = node.title?.trim() || undefined
  const name = node.name?.trim() || undefined
  const preset = node.preset?.trim() || undefined
  const raw =
    title ??
    name ??
    (node.taskPreview ? summarizeSubagentTask(node.taskPreview) : undefined) ??
    preset ??
    (node.kind.startsWith('openpi.subagent.') &&
    node.kind !== 'openpi.subagent.foreground' &&
    node.kind !== 'openpi.subagent.anchor'
      ? node.kind.slice('openpi.subagent.'.length)
      : childId !== undefined
        ? `Subagent #${childId}`
        : `Task #${node.taskId}`)
  return capitalizeSubagentName(raw)
}

export function subagentTooltip(node: OpenPiSubagentNode): string {
  if (node.preset && node.taskPreview) {
    return `${capitalizeSubagentName(node.preset)} · ${node.taskPreview}`
  }
  return node.taskPreview ?? subagentDisplayName(node)
}
