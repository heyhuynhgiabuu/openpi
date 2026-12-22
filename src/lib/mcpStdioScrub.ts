const FLAG_NAME_RE = /^--?[A-Za-z0-9_-]+$/
const SECRET_KEYWORD_RE =
  /(?:token|api[-_]?key|secret|password|passwd|pwd|auth|bearer|credential|(?:^|[-_])pat(?:$|[-_]))/i
const SHELL_EVAL_FLAG_RE =
  /^(?:-[ilux]*c|-[ilux]*ce|-[ilux]*ec|-e|-pe|-ne|-ec|-enc|-encodedcommand|\/[ck]|--?(?:eval|command))$/i
const KEY_WORD_FLAG_RE = /(?:^--?|[-_])key(?:$|[-_])/i
const ENV_KEY_WORD_RE = /(?:^|_)key(?:$|_)/i
const TRAILING_BEARER_RE = /\bbearer["'\\\s]*$/i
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

function scanEnvValueEnd(input: string, valueStart: number): number {
  const first = input[valueStart]
  if (first === '"' || first === "'") {
    const close = input.indexOf(first, valueStart + 1)
    // Fail closed to end-of-arg on unclosed quotes, backslash-before-quote, concatenated fragments, or trailing Bearer prefix.
    const isSimpleClosed =
      close !== -1 &&
      input[close - 1] !== '\\' &&
      (close + 1 === input.length || /\s/.test(input[close + 1] ?? ''))
    if (!isSimpleClosed) return input.length
    if (close + 1 < input.length && TRAILING_BEARER_RE.test(input.slice(valueStart + 1, close))) {
      return input.length
    }
    return close + 1
  }
  let valueEnd = valueStart
  while (valueEnd < input.length && !/\s/.test(input[valueEnd] ?? '')) valueEnd += 1
  if (
    valueEnd > valueStart &&
    TRAILING_BEARER_RE.test(input.slice(valueStart, valueEnd)) &&
    valueEnd < input.length
  ) {
    return input.length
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

function redactAttachedShellEvalArg(arg: string): string | null {
  const sepIdx = arg.search(/[=:]/)
  if (sepIdx > 0 && SHELL_EVAL_FLAG_RE.test(arg.slice(0, sepIdx))) {
    return `${arg.slice(0, sepIdx + 1)}[REDACTED]`
  }
  const quoteIdx = arg.search(/["']/)
  if (quoteIdx > 0 && SHELL_EVAL_FLAG_RE.test(arg.slice(0, quoteIdx))) {
    return `${arg.slice(0, quoteIdx)}[REDACTED]`
  }
  return null
}

function scrubInlineSecretFlags(input: string): string {
  const re = /(?:^|\s)(--?[A-Za-z0-9][A-Za-z0-9_-]*|\/[cCkK])(?=\s|=|:|["'])/g
  const out: string[] = []
  let cursor = 0
  let match = re.exec(input)
  while (match !== null) {
    const flag = match[1] ?? ''
    let valueStart = match.index + match[0].length
    const sep = input[valueStart]
    if (sep === '=' || sep === ':') {
      if (sep === ':' && !SHELL_EVAL_FLAG_RE.test(flag)) {
        match = re.exec(input)
        continue
      }
      valueStart += 1
    } else if (sep === '"' || sep === "'") {
      if (!SHELL_EVAL_FLAG_RE.test(flag)) {
        match = re.exec(input)
        continue
      }
    } else {
      while (valueStart < input.length && /\s/.test(input[valueStart] ?? '')) valueStart += 1
    }
    if (SHELL_EVAL_FLAG_RE.test(flag)) {
      out.push(input.slice(cursor, valueStart), '[REDACTED]')
      return out.join('')
    }
    if (isSecretFlagName(flag)) {
      const valueEnd = scanEnvValueEnd(input, valueStart)
      if (valueEnd > valueStart) {
        out.push(input.slice(cursor, valueStart), '[REDACTED]')
        cursor = valueEnd
        re.lastIndex = valueEnd
      }
    }
    match = re.exec(input)
  }
  if (cursor === 0) return input
  out.push(input.slice(cursor))
  return out.join('')
}

function scrubBearerTokens(input: string): string {
  const match = /\bBearer\s+/i.exec(input)
  if (!match) return input
  const valueStart = match.index + match[0].length
  if (valueStart >= input.length) return input
  return `${input.slice(0, valueStart)}[REDACTED]`
}

export function scrubStdioToken(raw: string): string {
  const eqIdx = raw.indexOf('=')
  if (eqIdx > 0 && eqIdx + 1 < raw.length) {
    const lhs = raw.slice(0, eqIdx)
    if (isSecretFlagName(lhs) || SHELL_EVAL_FLAG_RE.test(lhs)) {
      return `${lhs}=[REDACTED]`
    }
  }
  return scrubBearerTokens(scrubInlineSecretFlags(scrubEnvAssignments(raw))).replace(
    TOKEN_PREFIX_RE,
    '[REDACTED]'
  )
}

export function scrubStdioCommand(command: string, args: readonly string[] = []): string {
  const parts = [scrubStdioToken(command)]
  let redactNext = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (redactNext) {
      parts.push('[REDACTED]')
      redactNext = false
      continue
    }
    if (SHELL_EVAL_FLAG_RE.test(arg)) {
      parts.push(arg)
      if (i + 1 < args.length) parts.push('[REDACTED]')
      break
    }
    const attachedEval = redactAttachedShellEvalArg(arg)
    if (attachedEval !== null) {
      parts.push(attachedEval)
      break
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
