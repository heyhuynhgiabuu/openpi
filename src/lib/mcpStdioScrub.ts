const FLAG_NAME_RE = /^--?[A-Za-z0-9_-]+$/
const SECRET_KEYWORD_RE = /(?:token|api[-_]?key|secret|password|auth|bearer|credential)/i
const KEY_WORD_FLAG_RE = /(?:^--?|[-_])key(?:$|[-_])/i
const ENV_KEY_WORD_RE = /(?:^|_)key(?:$|_)/i
const TOKEN_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,})/g
const MAX_DISPLAY_CHARS = 300

function isSecretFlagName(name: string): boolean {
  return FLAG_NAME_RE.test(name) && (SECRET_KEYWORD_RE.test(name) || KEY_WORD_FLAG_RE.test(name))
}

function isSecretEnvKey(key: string): boolean {
  return (
    SECRET_KEYWORD_RE.test(key) ||
    ENV_KEY_WORD_RE.test(key) ||
    /[a-zA-Z0-9]Key(?:$|[A-Z0-9_])/.test(key) ||
    /(?:^|_)[Kk]ey[A-Z0-9]/.test(key) ||
    /(?:^|_)KEY[0-9]/.test(key) ||
    /(?:^|_)KEYID(?:$|[0-9_])/i.test(key)
  )
}

function findClosingQuote(input: string, quoteIdx: number): number {
  const quote = input[quoteIdx]
  for (let i = quoteIdx + 1; i < input.length; i += 1) {
    const ch = input[i]
    if (quote === '"' && ch === '\\') {
      i += 1
      continue
    }
    if (ch === quote) return i
  }
  return -1
}

function advanceQuoteState(
  input: string,
  from: number,
  to: number,
  openQuote: '' | '"' | "'"
): '' | '"' | "'" {
  let quote = openQuote
  for (let i = from; i < to; i += 1) {
    const ch = input[i]
    if (quote === '"') {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === '"') quote = ''
    } else if (quote === "'") {
      if (ch === "'") quote = ''
    } else if (ch === '"') {
      quote = '"'
    } else if (ch === "'") {
      const prev = i > 0 ? (input[i - 1] ?? '') : ''
      const next = input[i + 1] ?? ''
      if (!(/[a-z]/.test(prev) && /[a-z]/.test(next))) quote = "'"
    }
  }
  return quote
}

function scrubBearerTokens(input: string): string {
  const re = /\bBearer\s+/gi
  const out: string[] = []
  let cursor = 0
  let quotePos = 0
  let openQuote: '' | '"' | "'" = ''

  let match = re.exec(input)
  while (match !== null) {
    const valueStart = match.index + match[0].length
    if (valueStart >= input.length) break
    openQuote = advanceQuoteState(input, quotePos, match.index, openQuote)
    quotePos = valueStart
    const enclosingQuote = openQuote
    const first = input[valueStart]

    let valueEnd = valueStart
    if (!enclosingQuote && (first === '"' || first === "'")) {
      const close = findClosingQuote(input, valueStart)
      if (close !== -1 && /\bBearer\s/i.test(input.slice(valueStart + 1, close))) {
        valueEnd = valueStart
        quotePos = valueStart + 1
      } else {
        valueEnd = close !== -1 ? close + 1 : input.length
      }
    } else if (enclosingQuote === "'" && input.startsWith("'\\''", valueStart)) {
      const closeIdx = input.indexOf("'\\''", valueStart + 4)
      if (closeIdx !== -1) {
        valueEnd = closeIdx + 4
      } else {
        const outerClose = input.indexOf("'", valueStart + 4)
        valueEnd = outerClose !== -1 ? outerClose : input.length
      }
    } else if (first === '\\' && input[valueStart + 1] === '"') {
      valueEnd = valueStart + 2
      while (valueEnd < input.length) {
        const ch = input[valueEnd] ?? ''
        if (ch === '\\') {
          if (input[valueEnd + 1] === '"') {
            const after = input[valueEnd + 2]
            if (after === undefined || /[\s"']/.test(after)) {
              valueEnd += 2
              break
            }
            valueEnd += 2
            continue
          }
          if (enclosingQuote !== "'") {
            valueEnd += valueEnd + 1 < input.length ? 2 : 1
            continue
          }
        }
        if (enclosingQuote && ch === enclosingQuote) break
        valueEnd += 1
      }
    } else {
      while (valueEnd < input.length) {
        const ch = input[valueEnd] ?? ''
        if (enclosingQuote !== "'" && ch === '\\' && valueEnd + 1 < input.length) {
          valueEnd += 2
          continue
        }
        if (/\s/.test(ch) || (enclosingQuote && ch === enclosingQuote)) break
        valueEnd += 1
      }
    }

    if (valueEnd > valueStart) {
      out.push(input.slice(cursor, valueStart), '[REDACTED]')
      cursor = valueEnd
      quotePos = valueEnd
      re.lastIndex = valueEnd
    }
    match = re.exec(input)
  }

  if (cursor === 0) return input
  out.push(input.slice(cursor))
  return out.join('')
}

function scanSimpleValueEnd(input: string, start: number): number {
  const first = input[start]
  if (first === '"' || first === "'") {
    const close = findClosingQuote(input, start)
    return close !== -1 ? close + 1 : input.length
  }
  let end = start
  while (end < input.length && !/\s/.test(input[end] ?? '')) end += 1
  return end
}

function scanEnvValueEnd(input: string, valueStart: number): number {
  let valueEnd = scanSimpleValueEnd(input, valueStart)
  if (
    valueEnd > valueStart &&
    input.slice(valueStart, valueEnd).toLowerCase() === 'bearer' &&
    valueEnd < input.length &&
    /\s/.test(input[valueEnd] ?? '')
  ) {
    let nextStart = valueEnd
    while (nextStart < input.length && /\s/.test(input[nextStart] ?? '')) nextStart += 1
    if (nextStart < input.length) {
      valueEnd = scanSimpleValueEnd(input, nextStart)
    }
  }
  return valueEnd
}

function scrubEnvAssignments(input: string): string {
  const re = /\b([A-Za-z0-9_]+)=/g
  const out: string[] = []
  let cursor = 0

  let match = re.exec(input)
  while (match !== null) {
    const key = match[1] ?? ''
    const valueStart = match.index + match[0].length
    if (!isSecretEnvKey(key)) {
      match = re.exec(input)
      continue
    }

    const valueEnd = scanEnvValueEnd(input, valueStart)
    if (valueEnd > valueStart) {
      out.push(input.slice(cursor, valueStart), '[REDACTED]')
      cursor = valueEnd
      re.lastIndex = valueEnd
    }
    match = re.exec(input)
  }

  if (cursor === 0) return input
  out.push(input.slice(cursor))
  return out.join('')
}

export function scrubStdioToken(raw: string): string {
  const eqIdx = raw.indexOf('=')
  if (eqIdx > 0 && eqIdx + 1 < raw.length) {
    const lhs = raw.slice(0, eqIdx)
    if (isSecretFlagName(lhs)) return `${lhs}=[REDACTED]`
  }
  return scrubBearerTokens(scrubEnvAssignments(raw)).replace(TOKEN_PREFIX_RE, '[REDACTED]')
}

export function scrubStdioCommand(command: string, args: readonly string[] = []): string {
  const parts = [scrubStdioToken(command)]
  let redactNext = false
  for (const arg of args) {
    if (redactNext) {
      parts.push('[REDACTED]')
      redactNext = false
      continue
    }
    if (isSecretFlagName(arg)) {
      parts.push(arg)
      redactNext = true
      continue
    }
    parts.push(scrubStdioToken(arg))
  }
  const full = parts.join(' ')
  return full.length > MAX_DISPLAY_CHARS ? `${full.slice(0, MAX_DISPLAY_CHARS - 1)}…` : full
}
