import {
  findReadOnlyGitSubcommand,
  gitHardeningArgsForSubcommand,
  isReadOnlyCommandTokens,
  resolveAllowedCmdName,
  type CommandToken,
} from './orchestratorBashRules'

/**
 * Strict fail-closed read-only shell classifier for Orchestrator `plan` mode.
 * Returns `true` ONLY when every segment is an allowlisted inspection command with zero
 * env-var prefixes, custom binary paths, unquoted redirections, command/process substitutions,
 * or mutating/code-executing flags. Everything else returns `false` and parks behind user
 * confirmation (even in YOLO mode).
 */

interface TokenSpan extends CommandToken {
  start: number
  end: number
}

interface ShellChunk {
  raw: string
  separator: string
}

const GIT_SAFE_GLOBAL_ARGS =
  ' --no-pager -c core.fsmonitor=false -c core.pager=cat -c log.showSignature=false -c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false -c gpg.ssh.program=false'

function hasUnsafeShellConstructs(command: string): boolean {
  if (command.includes('\0')) return true
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    const next = command[i + 1]
    if (ch === undefined) break
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (ch === '\\') {
        if (next === '\n' || next === '\r') return true
        if (next !== undefined) i += 1
      } else if (ch === '"') quote = null
      else if (ch === '`' || ch === '$') return true
      continue
    }
    if (ch === '\\') {
      if (next === undefined || next === '\n' || next === '\r') return true
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (
      ch === '`' ||
      ch === '$' ||
      ch === '#' ||
      ch === '{' ||
      ch === '}' ||
      ch === '(' ||
      ch === ')'
    ) {
      return true
    }
    if (ch === '>' || ch === '<' || ch === '\r' || ch === '\v' || ch === '\f') return true
    if (ch === '&') {
      if (next === '&') {
        i += 1
        continue
      }
      return true
    }
  }
  return quote !== null
}

function splitChunksPreservingSeparators(command: string): ShellChunk[] {
  const chunks: ShellChunk[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    const next = command[i + 1]
    if (ch === undefined) break
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && next !== undefined) i += 1
      else if (ch === '"') quote = null
      continue
    }
    if (ch === '\\' && next !== undefined) {
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      chunks.push({ raw: command.slice(start, i), separator: command.slice(i, i + 2) })
      i += 1
      start = i + 1
      continue
    }
    if (ch === '|' || ch === ';' || ch === '\n') {
      chunks.push({ raw: command.slice(start, i), separator: ch })
      start = i + 1
    }
  }
  chunks.push({ raw: command.slice(start), separator: '' })
  return chunks
}

function tokenizeSegment(segment: string): TokenSpan[] | null {
  const tokens: TokenSpan[] = []
  let current = ''
  let tokenStart = -1
  let hasUnquotedGlob = false
  let canExpandToFlag = false
  let quote: "'" | '"' | null = null
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]
    const next = segment[i + 1]
    if (ch === undefined) break
    if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && next !== undefined) {
        current += next === '"' || next === '\\' || next === '$' || next === '`' ? next : ch + next
        i += 1
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '\\' && next !== undefined) {
      if (tokenStart < 0) tokenStart = i
      current += next
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      if (tokenStart < 0) tokenStart = i
      quote = ch
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (tokenStart >= 0) {
        tokens.push({
          value: current,
          hasUnquotedGlob,
          canExpandToFlag,
          start: tokenStart,
          end: i,
        })
        current = ''
        tokenStart = -1
        hasUnquotedGlob = false
        canExpandToFlag = false
      }
      continue
    }
    if (tokenStart < 0) tokenStart = i
    if (ch === '*' || ch === '?' || ch === '[') {
      hasUnquotedGlob = true
      if (current.length === 0 || current.startsWith('-')) canExpandToFlag = true
    }
    current += ch
  }
  if (quote !== null) return null
  if (tokenStart >= 0) {
    tokens.push({
      value: current,
      hasUnquotedGlob,
      canExpandToFlag,
      start: tokenStart,
      end: segment.length,
    })
  }
  return tokens
}

function hardenSegment(raw: string): string | null {
  const tokens = tokenizeSegment(raw)
  if (!tokens || tokens.length === 0) return null
  if (!isReadOnlyCommandTokens(tokens)) return null
  const first = tokens[0]
  if (!first || resolveAllowedCmdName(first.value) !== 'git') return raw

  const values = tokens.map((t) => t.value)
  const found = findReadOnlyGitSubcommand(values.slice(1))
  if (!found) return null
  const subToken = tokens[found.subIndex + 1]
  if (!subToken) return null
  const extra = gitHardeningArgsForSubcommand(found.sub)
  const extraSuffix = extra.length > 0 ? ` ${extra.join(' ')}` : ''
  return (
    raw.slice(0, first.end) +
    GIT_SAFE_GLOBAL_ARGS +
    raw.slice(first.end, subToken.end) +
    extraSuffix +
    raw.slice(subToken.end)
  )
}

/**
 * Classifies a shell command for Orchestrator Plan mode and returns a hardened command string
 * (with configured Git helpers disabled via `-c core.fsmonitor=false -c core.pager=cat` and
 * `--no-ext-diff --no-textconv` / `--no-textconv` for diff/show/log/blame) when strictly
 * read-only, or `null` when confirmation is required.
 */
export function hardenReadOnlyBashCommand(command: string): string | null {
  if (hasUnsafeShellConstructs(command)) return null
  const trimmed = command.replace(/^[ \t\n]+|[ \t\n]+$/g, '')
  if (!trimmed) return null
  const chunks = splitChunksPreservingSeparators(trimmed)
  let nonEmptyCount = 0
  let prevSeparator = ''
  const out: string[] = []
  for (const chunk of chunks) {
    if (/^[ \t]*$/.test(chunk.raw)) {
      if (
        chunk.separator === '|' ||
        chunk.separator === '&&' ||
        chunk.separator === '||' ||
        prevSeparator === '|' ||
        prevSeparator === '&&' ||
        prevSeparator === '||'
      ) {
        return null
      }
      out.push(chunk.raw + chunk.separator)
      prevSeparator = chunk.separator
      continue
    }
    const hardened = hardenSegment(chunk.raw)
    if (hardened === null) return null
    nonEmptyCount += 1
    out.push(hardened + chunk.separator)
    prevSeparator = chunk.separator
  }
  return nonEmptyCount > 0 ? out.join('') : null
}

export function isStrictlyReadOnlyBash(command: string): boolean {
  return hardenReadOnlyBashCommand(command) !== null
}
