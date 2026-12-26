import fs from 'node:fs'
import path from 'node:path'
import { FileError } from '@earendil-works/pi-durable/env'
import { CURATED_EGRESS_ALLOWLIST } from '../../../src/lib/egressAllowlist'
import type { PermissionRule } from '../../../src/lib/permissionTypes'
import { evaluateEgressHost, matchesNetworkHostPattern } from '../../services/egressPolicy'
import { checkProtectedPath } from '../../services/protectedPaths'
import type { GondolinResolvedSecret } from '../../services/gondolinSecretStore'

export const GUEST_WORKSPACE = '/workspace'

const SAFE_ENV_TEMPLATES: ReadonlySet<string> = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
])

const READ_ONLY_VFS_OPS: ReadonlySet<string> = new Set([
  'stat',
  'lstat',
  'readdir',
  'read',
  'readFile',
  'read_file',
  'readlink',
  'realpath',
  'access',
  'statfs',
  'release',
  'close',
  'lookup',
  'getattr',
  'getxattr',
  'listxattr',
])

const POSIX_WRITE_OPEN_FLAGS = 0o3 | 0o100 | 0o1000 | 0o2000

export function isGondolinShadowedSegment(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower === '.git') return true
  if (lower === '.env') return true
  return lower.startsWith('.env.') && !SAFE_ENV_TEMPLATES.has(lower)
}

/**
 * Match `.git` (regular worktree pointer file OR directory, any nesting, case-insensitive)
 * and `.env` / `.env.*` secret files or directories (excluding safe templates).
 */
export function isGondolinShadowedVfsPath(vfsPath: string): boolean {
  const normalized = vfsPath.replace(/\\/g, '/')
  for (const seg of normalized.split('/')) {
    if (seg && isGondolinShadowedSegment(seg)) return true
  }
  return false
}

export function isMutatingGondolinVfsOp(op: string, flags?: string | number): boolean {
  if (READ_ONLY_VFS_OPS.has(op)) return false
  if (op === 'open') {
    if (typeof flags === 'string') return flags.length === 0 || /[wa+x]/i.test(flags)
    if (typeof flags === 'number') return (flags & POSIX_WRITE_OPEN_FLAGS) !== 0
    return true
  }
  return true
}

/**
 * Walk every existing path prefix under `canonicalWorkspace` with `lstatSync` and reject
 * any dangling symlink, unreadable symlink, or symlink resolving outside the workspace or
 * onto a protected path (`.git`, `.env*`, etc.).
 */
export function rejectUnsafeSymlinkPrefix(
  canonicalWorkspace: string,
  canonicalHostPath: string,
  rawPath: string
): FileError | null {
  const rel = path.relative(canonicalWorkspace, canonicalHostPath)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return new FileError('permission_denied', 'Path escapes Gondolin mounted workspace', rawPath)
  }
  if (!rel) return null
  let cursor = canonicalWorkspace
  for (const seg of rel.split(path.sep)) {
    cursor = path.join(cursor, seg)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(cursor)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' || code === 'ENOTDIR') break
      return new FileError(
        'permission_denied',
        'Unable to inspect Gondolin workspace path',
        rawPath
      )
    }
    if (!stat.isSymbolicLink()) continue
    let resolved: string
    try {
      resolved = fs.realpathSync(cursor)
    } catch {
      return new FileError(
        'permission_denied',
        'Dangling or unreadable symlink rejected inside Gondolin workspace',
        rawPath
      )
    }
    const targetViolation = checkProtectedPath(resolved, canonicalWorkspace)
    if (
      targetViolation &&
      (targetViolation.level === 'hard' || targetViolation.level === 'scope')
    ) {
      return new FileError(
        'permission_denied',
        `Gondolin workspace jail: ${targetViolation.reason}`,
        rawPath
      )
    }
    const resolvedRel = path.relative(canonicalWorkspace, resolved)
    if (
      resolvedRel === '..' ||
      resolvedRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(resolvedRel)
    ) {
      return new FileError(
        'permission_denied',
        'Symlink escapes Gondolin mounted workspace',
        rawPath
      )
    }
    if (isGondolinShadowedVfsPath(resolvedRel)) {
      return new FileError(
        'permission_denied',
        'Gondolin workspace jail: symlink targets shadowed path',
        rawPath
      )
    }
  }
  return null
}

/**
 * Compute declarative `allowedHosts` for Gondolin's native `gondolind` netstack from
 * `CURATED_EGRESS_ALLOWLIST` + `local` `network_host` Allow rules, minus exact hosts denied
 * by any `local` `network_host` Deny rule. Never auto-adds unapproved secret hosts.
 */
export function computeGondolinAllowedHosts(rules: readonly PermissionRule[]): string[] {
  const denyPatterns = rules
    .filter((r) => r.scope === 'local' && r.category === 'network_host' && r.action === 'deny')
    .map((r) => r.pattern)

  const candidates = new Set<string>(CURATED_EGRESS_ALLOWLIST)
  for (const rule of rules) {
    if (rule.scope === 'local' && rule.category === 'network_host' && rule.action === 'allow') {
      candidates.add(rule.pattern)
    }
  }

  const out: string[] = []
  for (const host of candidates) {
    if (
      !host.startsWith('*.') &&
      denyPatterns.some((pattern) => matchesNetworkHostPattern(pattern, host))
    ) {
      continue
    }
    out.push(host)
  }
  return out
}

/**
 * Dynamic request-time egress check aligned 1:1 with Coca's `evaluateEgressHost`.
 * Enforces explicit Deny rules immediately (even mid-session) and blocks non-HTTP(S) schemes,
 * raw IP literals, and non-80/443 ports.
 */
export function evaluateGondolinRequestUrl(
  rawUrl: string,
  rules: readonly PermissionRule[]
): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  return evaluateEgressHost(parsed.hostname, port, rules).allowed
}

/**
 * Intersect each secret's configured destination hosts with `evaluateEgressHost(..., 443, rules)`
 * so a secret is never injected for a host denied by policy or absent from allowed egress.
 */
export function scopeSecretsToAllowedEgress(
  secrets: Readonly<Record<string, GondolinResolvedSecret>>,
  rules: readonly PermissionRule[]
): Record<string, { hosts: string[]; value: string }> {
  const scoped: Record<string, { hosts: string[]; value: string }> = {}
  for (const [name, entry] of Object.entries(secrets)) {
    const allowedHosts = entry.hosts.filter((host) => evaluateEgressHost(host, 443, rules).allowed)
    scoped[name] = { hosts: allowedHosts, value: entry.value }
  }
  return scoped
}

/** Map `/workspace` and `/workspace/...` guest paths back to the canonical host workspace root. */
export function mapGondolinGuestPathToHost(target: string, canonicalWorkspace: string): string {
  const clean = target.replace(/\\/g, '/')
  if (clean === GUEST_WORKSPACE) return canonicalWorkspace
  if (clean.startsWith(`${GUEST_WORKSPACE}/`)) {
    return path.resolve(canonicalWorkspace, clean.slice(GUEST_WORKSPACE.length + 1))
  }
  return target
}

/**
 * Reject any guest-created symlink whose resolved target escapes `/workspace` or points into
 * shadowed `.git` / `.env*` paths.
 */
export function isUnsafeGondolinSymlinkTarget(linkVfsPath: string, target: string): boolean {
  if (!target || target.includes('\0')) return true
  const cleanTarget = target.replace(/\\/g, '/')
  let resolvedGuest: string
  if (cleanTarget.startsWith('/')) {
    resolvedGuest = path.posix.normalize(cleanTarget)
  } else {
    const normalizedLink = path.posix.normalize(`/${linkVfsPath.replace(/\\/g, '/')}`)
    const guestLink =
      normalizedLink === GUEST_WORKSPACE || normalizedLink.startsWith(`${GUEST_WORKSPACE}/`)
        ? normalizedLink
        : path.posix.join(GUEST_WORKSPACE, normalizedLink.replace(/^\/+/, ''))
    resolvedGuest = path.posix.resolve(path.posix.dirname(guestLink), cleanTarget)
  }
  if (resolvedGuest !== GUEST_WORKSPACE && !resolvedGuest.startsWith(`${GUEST_WORKSPACE}/`)) {
    return true
  }
  const subPath = resolvedGuest.slice(GUEST_WORKSPACE.length) || '/'
  return isGondolinShadowedVfsPath(subPath)
}
