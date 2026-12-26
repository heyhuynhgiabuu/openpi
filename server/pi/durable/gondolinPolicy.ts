import path from 'node:path'
import { CURATED_EGRESS_ALLOWLIST } from '../../../src/lib/egressAllowlist'
import type { PermissionRule } from '../../../src/lib/permissionTypes'
import { evaluateEgressHost, matchesNetworkHostPattern } from '../../services/egressPolicy'
import type { GondolinResolvedSecret } from '../../services/gondolinSecretStore'

export const GUEST_WORKSPACE = '/workspace'

const SAFE_ENV_TEMPLATES: ReadonlySet<string> = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
])

const MUTATING_VFS_OPS: ReadonlySet<string> = new Set([
  'write_file',
  'write',
  'truncate',
  'unlink',
  'rename',
  'mkdir',
  'rmdir',
  'chmod',
  'symlink',
  'link',
])

export function isGondolinShadowedSegment(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower === '.git') return true
  if (lower === '.env') return true
  return lower.startsWith('.env.') && !SAFE_ENV_TEMPLATES.has(lower)
}

/**
 * Match `.git` (regular worktree pointer file OR directory, any nesting, case-insensitive)
 * and `.env` / `.env.*` secret files (excluding safe templates).
 */
export function isGondolinShadowedVfsPath(vfsPath: string): boolean {
  const normalized = vfsPath.replace(/\\/g, '/')
  const segments = normalized.split('/').filter(Boolean)
  for (const seg of segments) {
    if (seg.toLowerCase() === '.git') return true
  }
  const base = segments[segments.length - 1]
  if (!base) return false
  return isGondolinShadowedSegment(base)
}

export function isMutatingGondolinVfsOp(op: string, flags?: string | number): boolean {
  if (MUTATING_VFS_OPS.has(op)) return true
  if (op === 'open') {
    if (typeof flags === 'string') return /[wa+x]/i.test(flags)
    if (typeof flags === 'number') return (flags & 0o3) !== 0
  }
  return false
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
