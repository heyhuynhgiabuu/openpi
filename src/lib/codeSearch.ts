export interface CodeSearchMatch {
  index: number
  length: number
}

export interface CodeSearchOptions {
  text: string
  query?: string
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  from?: number
  to?: number
}

const WORD_CHAR_RE = /[A-Za-z0-9_$]/

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : ''
  const after = end < text.length ? text[end] : ''
  const startIsWord = start < text.length && WORD_CHAR_RE.test(text[start])
  const endIsWord = end > 0 && WORD_CHAR_RE.test(text[end - 1])
  if (startIsWord && before && WORD_CHAR_RE.test(before)) return false
  if (endIsWord && after && WORD_CHAR_RE.test(after)) return false
  return true
}

function compileSearchRegex(options: CodeSearchOptions): RegExp | null {
  const query = options.query ?? ''
  if (!query) return null
  const flags = options.caseSensitive ? 'gm' : 'gim'
  try {
    const source = options.regex ? query : escapeRegexLiteral(query)
    return new RegExp(source, flags)
  } catch {
    return null
  }
}

export function isValidCodeSearchQuery(options: CodeSearchOptions): boolean {
  return compileSearchRegex(options) !== null
}

export function collectCodeSearchMatches(options: CodeSearchOptions): CodeSearchMatch[] {
  const regex = compileSearchRegex(options)
  if (!regex) return []

  const text = options.text ?? ''
  const from = Math.max(0, Math.min(options.from ?? 0, text.length))
  const to = Math.max(from, Math.min(options.to ?? text.length, text.length))
  if (from >= to) return []

  const slice = text.slice(from, to)
  const matches: CodeSearchMatch[] = []
  let exec = regex.exec(slice)
  while (exec !== null) {
    const matchText = exec[0]
    if (matchText.length === 0) {
      regex.lastIndex += 1
      if (regex.lastIndex > slice.length) break
      exec = regex.exec(slice)
      continue
    }
    const start = from + exec.index
    const end = start + matchText.length
    if (!options.wholeWord || isWordBoundary(text, start, end)) {
      matches.push({ index: start, length: matchText.length })
    }
    exec = regex.exec(slice)
  }

  return matches
}

/** Return 1-based line number for a 0-based character offset in `text`. */
export function lineNumberAtOffset(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, text.length))
  let line = 1
  for (let i = 0; i < clamped; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

/** Collect 1-based line numbers for sorted `matches` in a single O(N + M) pass. */
export function collectMatchLineNumbers(
  text: string,
  matches: readonly CodeSearchMatch[]
): Set<number> {
  const lines = new Set<number>()
  let line = 1
  let pos = 0
  for (const match of matches) {
    const target = Math.max(pos, Math.min(match.index, text.length))
    while (pos < target) {
      if (text.charCodeAt(pos) === 10) line += 1
      pos += 1
    }
    lines.add(line)
  }
  return lines
}
