import { homedir } from 'node:os'
import path from 'node:path'
import type {
  PermissionRule,
  PermissionRuleAction,
  PermissionRuleCategory,
  PermissionScope,
} from '../../src/lib/permissionTypes'
import { isWindowsRemotePath } from '../git/remotePath'
import { userNavigationAllowed } from './browser/browserPolicy'
import { matchesNetworkHostPattern, normalizeNetworkHostPattern } from './egressPolicy'
import { sanitizeMcpSegment, uniqueServerSegment } from './mcpNaming'
import { canonicalizeLocalPath, isUnder, normalizeForCompare } from './protectedPathsNorm'

const MCP_RULE_PATTERN_RE = /^mcp__([A-Za-z0-9_.:/@-]+)__(?:([A-Za-z0-9_.-]+)|\*)$/

function expandLocalHome(raw: string): string {
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(homedir(), raw.slice(2))
  }
  return raw
}

function stripTrailingSlash(p: string, root: string): string {
  let out = p
  while (out.length > root.length && out.endsWith('/')) out = out.slice(0, -1)
  return out
}

function normalizeRemotePath(raw: string): string {
  const clean = raw.replace(/\\/g, '/')
  if (isWindowsRemotePath(clean)) {
    const resolved = path.win32.resolve(raw).replace(/\\/g, '/')
    const driveRoot = resolved.slice(0, 3) // e.g. "C:/"
    return stripTrailingSlash(resolved, driveRoot)
  }
  if (clean === '~') return '~'
  if (clean.startsWith('~/')) {
    const rest = stripTrailingSlash(path.posix.normalize(clean.slice(2)), '')
    if (rest === '.' || rest === '') return '~'
    if (rest === '..' || rest.startsWith('../')) {
      return stripTrailingSlash(path.posix.resolve('/', rest), '/')
    }
    return `~/${rest}`
  }
  return stripTrailingSlash(path.posix.resolve('/', clean), '/')
}

/**
 * Validate and normalize a user-entered rule pattern by category and scope.
 * Throws an Error with a user-facing message when the pattern is invalid.
 */
export function normalizeRulePattern(
  scope: PermissionScope,
  category: PermissionRuleCategory,
  rawPattern: string
): string {
  const trimmed = rawPattern.trim()
  if (!trimmed) throw new Error('Rule pattern cannot be empty.')

  switch (category) {
    case 'file_read':
    case 'file_write': {
      if (scope === 'remote') return normalizeRemotePath(trimmed)
      return canonicalizeLocalPath(expandLocalHome(trimmed))
    }
    case 'mcp_tool': {
      if (!MCP_RULE_PATTERN_RE.test(trimmed)) {
        throw new Error(
          'MCP rule must match mcp__<server>__<tool> or mcp__<server>__* (e.g. mcp__github__*).'
        )
      }
      return trimmed
    }
    case 'browser_url': {
      const verdict = userNavigationAllowed(trimmed)
      if (verdict.type === 'blocked') throw new Error(verdict.reason)
      try {
        return new URL(verdict.url).origin
      } catch {
        throw new Error(`"${trimmed}" is not a valid URL or domain.`)
      }
    }
    case 'network_host': {
      if (scope === 'remote') {
        throw new Error('Network egress rules only apply to local sandboxed commands.')
      }
      return normalizeNetworkHostPattern(trimmed)
    }
    default: {
      const exhaustive: never = category
      return exhaustive
    }
  }
}

function matchesPathRule(
  scope: PermissionScope,
  action: PermissionRuleAction,
  pattern: string,
  target: string
): boolean {
  if (scope === 'remote') {
    const rawPattern = normalizeRemotePath(pattern)
    const rawTarget = normalizeRemotePath(target)
    const ci = isWindowsRemotePath(rawPattern) || isWindowsRemotePath(rawTarget)
    const cleanPattern = ci ? rawPattern.toLowerCase() : rawPattern
    const cleanTarget = ci ? rawTarget.toLowerCase() : rawTarget
    if (cleanTarget === cleanPattern) return true
    if (cleanPattern === '/' || /^[a-z]:\/$/i.test(cleanPattern)) {
      return cleanTarget.startsWith(cleanPattern)
    }
    return cleanTarget.startsWith(`${cleanPattern}/`)
  }
  const resolvedTarget = path.resolve(target)
  const canonicalTarget = canonicalizeLocalPath(resolvedTarget)
  const resolvedPattern = path.resolve(pattern)
  // Permissive `allow` rules require canonical target containment against the stored pattern
  // without re-following symlinks on the pattern (prevents symlink escape / later symlink swap).
  if (action === 'allow') {
    return (
      isUnder(canonicalTarget, resolvedPattern) ||
      normalizeForCompare(canonicalTarget) === normalizeForCompare(resolvedPattern)
    )
  }
  const canonicalPattern = canonicalizeLocalPath(resolvedPattern)
  return (
    isUnder(resolvedTarget, resolvedPattern) ||
    isUnder(canonicalTarget, canonicalPattern) ||
    normalizeForCompare(resolvedTarget) === normalizeForCompare(resolvedPattern) ||
    normalizeForCompare(canonicalTarget) === normalizeForCompare(canonicalPattern)
  )
}

function matchesMcpRule(action: PermissionRuleAction, pattern: string, toolName: string): boolean {
  if (pattern === toolName) return true
  if (!pattern.startsWith('mcp__')) return false
  const body = pattern.slice('mcp__'.length)
  if (body.endsWith('__*')) {
    const ruleServer = body.slice(0, -3)
    return ruleServer.length > 0 && toolName.startsWith(`mcp__${uniqueServerSegment(ruleServer)}__`)
  }
  const splits: Array<{ server: string; tool: string }> = []
  for (let idx = body.indexOf('__'); idx !== -1; idx = body.indexOf('__', idx + 1)) {
    const server = body.slice(0, idx)
    const tool = body.slice(idx + 2)
    if (server && tool) splits.push({ server, tool })
  }
  // Permissive `allow` rules only normalize unambiguous single-`__` raw patterns so an exact allow
  // can never broaden onto a second server; canonical exposed names still match via exact equality above.
  // Restrictive `deny`/`ask` rules fail closed across every valid `__` split boundary.
  if (action === 'allow' && splits.length !== 1) return false
  return splits.some(
    ({ server, tool }) =>
      toolName === `mcp__${uniqueServerSegment(server)}__${sanitizeMcpSegment(tool)}`
  )
}

function ruleMatchesTarget(rule: PermissionRule, target: string): boolean {
  switch (rule.category) {
    case 'file_read':
    case 'file_write':
      return matchesPathRule(rule.scope, rule.action, rule.pattern, target)
    case 'mcp_tool':
      return matchesMcpRule(rule.action, rule.pattern, target)
    case 'browser_url':
      return rule.pattern.toLowerCase() === target.toLowerCase()
    case 'network_host':
      return matchesNetworkHostPattern(rule.pattern, target)
    default: {
      const exhaustive: never = rule.category
      return exhaustive
    }
  }
}

const ACTION_PRECEDENCE: Readonly<Record<PermissionRuleAction, number>> = {
  allow: 1,
  ask: 2,
  deny: 3,
}

/**
 * Evaluate matching rules with strict precedence: `deny` > `ask` > `allow`.
 * Returns `null` when no rule matches.
 */
export function matchPermissionRule(
  rules: readonly PermissionRule[],
  scope: PermissionScope,
  category: PermissionRuleCategory,
  target: string
): PermissionRuleAction | null {
  let winner: PermissionRuleAction | null = null
  for (const rule of rules) {
    if (rule.scope !== scope || rule.category !== category) continue
    if (!ruleMatchesTarget(rule, target)) continue
    if (winner === null || ACTION_PRECEDENCE[rule.action] > ACTION_PRECEDENCE[winner]) {
      winner = rule.action
      if (winner === 'deny') return 'deny'
    }
  }
  return winner
}
