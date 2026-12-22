const SECRET_FLAG_NAME_RE =
  /^--?[A-Za-z0-9_-]*(?:token|api[-_]?key|secret|password|auth|bearer|credential)$/i
const SECRET_FLAG_EQ_RE =
  /^(--?[A-Za-z0-9_-]*(?:token|api[-_]?key|secret|password|auth|bearer|credential)[^=]*=)(.+)$/i
const SECRET_ENV_ASSIGN_RE =
  /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|AUTH|BEARER|CREDENTIAL)[A-Za-z0-9_]*)=([^\s]+)/gi
const BEARER_RE = /\bBearer\s+\S+/gi
const TOKEN_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,})/g
const MAX_DISPLAY_CHARS = 300

export function scrubStdioToken(raw: string): string {
  const flagMatch = SECRET_FLAG_EQ_RE.exec(raw)
  if (flagMatch) return `${flagMatch[1]}[REDACTED]`
  return raw
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(SECRET_ENV_ASSIGN_RE, '$1=[REDACTED]')
    .replace(TOKEN_PREFIX_RE, '[REDACTED]')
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
    if (SECRET_FLAG_NAME_RE.test(arg)) {
      parts.push(arg)
      redactNext = true
      continue
    }
    parts.push(scrubStdioToken(arg))
  }
  const full = parts.join(' ')
  return full.length > MAX_DISPLAY_CHARS ? `${full.slice(0, MAX_DISPLAY_CHARS - 1)}…` : full
}
