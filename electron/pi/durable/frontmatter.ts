/**
 * Lightweight YAML-like frontmatter parser shared by durable skills, prompts, and subagent presets.
 * Handles CRLF, single-line `key: value` pairs, quoted strings, booleans, and bracket/comma lists.
 */

export interface ParsedFrontmatter {
  fields: Record<string, string>
  body: string
}

function parseFieldValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ''
  const first = trimmed[0]
  if (first === '"' || first === "'") {
    const closing = trimmed.lastIndexOf(first)
    if (closing > 0) return trimmed.slice(1, closing)
    return trimmed
  }
  return trimmed.replace(/\s+#.*$/, '').trim()
}

/** Parse leading `---` frontmatter block and return lower-cased keys plus trimmed body. */
export function parseFrontmatter(source: string): ParsedFrontmatter {
  const normalized = source.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { fields: {}, body: normalized.trim() }
  }
  const rest = normalized.slice(3)
  const closingMatch = /\n---[ \t]*(?:\n|$)/.exec(rest)
  if (!closingMatch || closingMatch.index === undefined) {
    return { fields: {}, body: normalized.trim() }
  }
  const block = rest.slice(1, closingMatch.index)
  const body = rest.slice(closingMatch.index + closingMatch[0].length).trim()
  const fields: Record<string, string> = {}
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = parseFieldValue(line.slice(idx + 1))
    if (key && value) fields[key] = value
  }
  return { fields, body }
}

/** Strip a leading `---` frontmatter block and return the trimmed markdown body. */
export function stripFrontmatter(source: string): string {
  return parseFrontmatter(source).body
}

/** Parse a frontmatter boolean field (`true` / `false`). */
export function parseFrontmatterBoolean(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true'
}

/** Parse a frontmatter comma- or bracket-delimited string list. */
export function parseFrontmatterList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined
  const cleaned = raw.replace(/^\[|\]$/g, '')
  const items = cleaned
    .split(',')
    .map((item) => item.trim().replace(/^["']|["']$/g, ''))
    .filter((item) => item.length > 0)
  return items.length > 0 ? items : undefined
}
