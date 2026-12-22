const FLAG_NAME_RE = /^--?[A-Za-z0-9_-]+$/
const SECRET_KEYWORD_RE = /(?:token|api[-_]?key|secret|password|auth|bearer|credential)/i
const KEY_WORD_FLAG_RE = /(?:^--?|[-_])key(?:$|[-_])/i
const ENV_KEY_WORD_RE = /(?:^|_)key(?:$|_)/i
const BEARER_RE = /\bBearer\s+\S+/gi
const TOKEN_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,})/g
const MAX_DISPLAY_CHARS = 300

function isSecretFlagName(name: string): boolean {
  return FLAG_NAME_RE.test(name) && (SECRET_KEYWORD_RE.test(name) || KEY_WORD_FLAG_RE.test(name))
}

function isSecretEnvKey(key: string): boolean {
  return SECRET_KEYWORD_RE.test(key) || ENV_KEY_WORD_RE.test(key)
}

function scrubEnvAssignments(input: string): string {
  const re = /\b([A-Za-z0-9_]+)=/g
  const out: string[] = []
  let cursor = 0
  let noDoubleQuote = false
  let noSingleQuote = false

  let match = re.exec(input)
  while (match !== null) {
    const key = match[1] ?? ''
    const valueStart = match.index + match[0].length
    if (!isSecretEnvKey(key)) {
      match = re.exec(input)
      continue
    }

    let valueEnd = valueStart
    const first = input[valueStart]
    if ((first === '"' && !noDoubleQuote) || (first === "'" && !noSingleQuote)) {
      const close = input.indexOf(first, valueStart + 1)
      if (close !== -1) {
        valueEnd = close + 1
      } else if (first === '"') {
        noDoubleQuote = true
      } else {
        noSingleQuote = true
      }
    }
    if (valueEnd === valueStart) {
      while (valueEnd < input.length && !/\s/.test(input[valueEnd] ?? '')) valueEnd += 1
    }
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
  return scrubEnvAssignments(raw.replace(BEARER_RE, 'Bearer [REDACTED]')).replace(
    TOKEN_PREFIX_RE,
    '[REDACTED]'
  )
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
