import { splitShellSegments } from './bashGuards'
import { isReadOnlyCommandTokens } from './orchestratorBashRules'

/**
 * Strict fail-closed read-only shell classifier for Orchestrator `plan` mode.
 * Returns `true` ONLY when every segment is an allowlisted inspection command with zero
 * env-var prefixes, custom binary paths, unquoted redirections, command/process substitutions,
 * or mutating/code-executing flags. Everything else returns `false` and parks behind user
 * confirmation (even in YOLO mode).
 */

function hasUnsafeShellConstructs(command: string): boolean {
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
      if (next === '\n' || next === '\r') return true
      if (next !== undefined) i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '`' || ch === '$') return true
    if (ch === '>') return true
    if (ch === '<' && (next === '(' || next === '>' || next === '<')) return true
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

function tokenizeSegment(segment: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let hasToken = false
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
        current += next
        i += 1
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '\\' && next !== undefined) {
      current += next
      hasToken = true
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote !== null) return null
  if (hasToken) tokens.push(current)
  return tokens
}

function isReadOnlySegment(segment: string): boolean {
  const tokens = tokenizeSegment(segment)
  if (!tokens || tokens.length === 0) return false
  return isReadOnlyCommandTokens(tokens)
}

export function isStrictlyReadOnlyBash(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed || hasUnsafeShellConstructs(trimmed)) return false
  const segments = splitShellSegments(trimmed)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
  return segments.length > 0 && segments.every(isReadOnlySegment)
}
