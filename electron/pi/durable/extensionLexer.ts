/**
 * Minimal JS/TS tokenizer for `extensionCompat.ts`.
 *
 * `typescript` is a devDependency and must not be bundled into Electron main. This scanner skips
 * comments, string/template bodies, and regex literals so `analyseSource` never matches commented
 * or quoted calls while keeping zero runtime dependencies.
 */

export type SourceToken =
  | { kind: 'ident'; value: string }
  | { kind: 'number'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'punct'; value: string }

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'in',
  'of',
  'new',
  'yield',
  'await',
])

const IDENT_START = /[A-Za-z_$]/
const IDENT_CONT = /[A-Za-z0-9_$]/
const DIGIT = /[0-9]/
const NUMBER_CONT = /[0-9A-Za-z_.]/

function canStartRegex(prev: SourceToken | undefined): boolean {
  if (!prev) return true
  if (prev.kind === 'punct') return prev.value !== ')' && prev.value !== ']'
  if (prev.kind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value)
  return false
}

function readQuoted(source: string, start: number, quote: string): { value: string; next: number } {
  let value = ''
  let i = start + 1
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\' && i + 1 < source.length) {
      value += source[i + 1]
      i += 2
      continue
    }
    if (ch === quote) return { value, next: i + 1 }
    value += ch
    i += 1
  }
  return { value, next: i }
}

function skipRegex(source: string, start: number): number {
  let i = start + 1
  let inClass = false
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '[') inClass = true
    else if (ch === ']') inClass = false
    else if (ch === '/' && !inClass) {
      i += 1
      while (i < source.length && /[a-z]/i.test(source[i] ?? '')) i += 1
      return i
    } else if (ch === '\n') {
      return i
    }
    i += 1
  }
  return i
}

function readTemplate(source: string, start: number, out: SourceToken[]): number {
  let raw = ''
  let hasExpr = false
  let i = start + 1
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\' && i + 1 < source.length) {
      raw += source[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      if (!hasExpr) out.push({ kind: 'string', value: raw })
      return i + 1
    }
    if (ch === '$' && source[i + 1] === '{') {
      hasExpr = true
      i = scanRange(source, i + 2, out, true)
      continue
    }
    raw += ch
    i += 1
  }
  if (!hasExpr) out.push({ kind: 'string', value: raw })
  return i
}

function scanRange(
  source: string,
  start: number,
  out: SourceToken[],
  stopAtClosingBrace: boolean
): number {
  let i = start
  let braceDepth = 0
  while (i < source.length) {
    const ch = source[i] ?? ''
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2)
      i = nl === -1 ? source.length : nl + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (ch === '/' && canStartRegex(out.at(-1))) {
      i = skipRegex(source, i)
      out.push({ kind: 'punct', value: '/regex/' })
      continue
    }
    if (ch === "'" || ch === '"') {
      const parsed = readQuoted(source, i, ch)
      out.push({ kind: 'string', value: parsed.value })
      i = parsed.next
      continue
    }
    if (ch === '`') {
      i = readTemplate(source, i, out)
      continue
    }
    if (stopAtClosingBrace) {
      if (ch === '{') braceDepth += 1
      else if (ch === '}') {
        if (braceDepth === 0) return i + 1
        braceDepth -= 1
      }
    }
    if (IDENT_START.test(ch)) {
      let end = i + 1
      while (end < source.length && IDENT_CONT.test(source[end] ?? '')) end += 1
      out.push({ kind: 'ident', value: source.slice(i, end) })
      i = end
      continue
    }
    if (DIGIT.test(ch) || (ch === '.' && DIGIT.test(source[i + 1] ?? ''))) {
      let end = i + 1
      while (end < source.length) {
        const cur = source[end] ?? ''
        if (NUMBER_CONT.test(cur)) {
          end += 1
          continue
        }
        if ((cur === '+' || cur === '-') && (source[end - 1] === 'e' || source[end - 1] === 'E')) {
          end += 1
          continue
        }
        break
      }
      out.push({ kind: 'number', value: source.slice(i, end) })
      i = end
      continue
    }
    if (ch === '?' && source[i + 1] === '.') {
      out.push({ kind: 'punct', value: '?.' })
      i += 2
      continue
    }
    out.push({ kind: 'punct', value: ch })
    i += 1
  }
  return i
}

export function tokenizeSource(source: string): SourceToken[] {
  const tokens: SourceToken[] = []
  scanRange(source, 0, tokens, false)
  return tokens
}
