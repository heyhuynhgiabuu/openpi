import { CURATED_EGRESS_ALLOWLIST_SET } from '../../src/lib/egressAllowlist'
import type { PermissionRule, PermissionRuleAction } from '../../src/lib/permissionTypes'
import { isIpLiteralHost, isPublicIpAddress } from './egressIpGuard'
export {
  matchesNoProxy,
  parseUpstreamProxyFromEnv,
  type UpstreamProxyConfig,
  type UpstreamProxyEndpoint,
} from './egressUpstreamProxy'

const ALLOWED_EGRESS_PORTS: ReadonlySet<number> = new Set([80, 443])
const CONTROL_OR_SPACE_RE = /[\s\r\n\0]/
const FORBIDDEN_HOST_CHARS_RE = /[:/?#@[\]\\]/
const VALID_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Multi-label public/shared hosting suffixes where a wildcard (`*.suffix`) would
 * over-broadly allowlist unrelated third-party tenants.
 */
const DISALLOWED_WILDCARD_SUFFIXES: ReadonlySet<string> = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'co.kr',
  'com.br',
  'com.cn',
  'com.sg',
  'com.tw',
  'github.io',
  'githubusercontent.com',
  'pages.dev',
  'vercel.app',
  'netlify.app',
  'herokuapp.com',
  'cloudfront.net',
  's3.amazonaws.com',
  'amazonaws.com',
  'azurewebsites.net',
  'googleapis.com',
  'appspot.com',
  'web.app',
  'firebaseapp.com',
  'workers.dev',
])

const ACTION_PRECEDENCE: Readonly<Record<PermissionRuleAction, number>> = {
  allow: 1,
  ask: 2,
  deny: 3,
}

export type EgressHostDecision =
  | { allowed: true; host: string; reason: string }
  | { allowed: false; host: string; reason: string }

function normalizeHostnameStrict(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || CONTROL_OR_SPACE_RE.test(trimmed)) {
    throw new Error('Host must not be empty or contain whitespace.')
  }
  if (trimmed.includes('://') || FORBIDDEN_HOST_CHARS_RE.test(trimmed)) {
    throw new Error('Enter a bare hostname or *.domain (no scheme, port, path, or credentials).')
  }
  if (trimmed.includes('*')) {
    throw new Error('Wildcards are only supported as a leading "*." prefix (e.g. *.example.com).')
  }
  const stripped = trimmed.replace(/\.+$/, '')
  if (!stripped) throw new Error('Host cannot be empty.')
  if (isIpLiteralHost(stripped)) {
    throw new Error('IP literals are not allowed in network egress rules; use a DNS hostname.')
  }
  let normalized: string
  try {
    normalized = new URL(`https://${stripped}`).hostname.toLowerCase().replace(/\.+$/, '')
  } catch {
    throw new Error(`"${raw}" is not a valid hostname.`)
  }
  if (!normalized || isIpLiteralHost(normalized)) {
    throw new Error(`"${raw}" is not a valid DNS hostname.`)
  }
  const labels = normalized.split('.')
  if (labels.length < 2 || labels.some((label) => !VALID_LABEL_RE.test(label))) {
    throw new Error(`"${raw}" must be a valid multi-label DNS hostname (e.g. api.example.com).`)
  }
  return normalized
}

/**
 * Validate and canonicalize a `network_host` rule pattern (`example.com` or `*.example.com`).
 */
export function normalizeNetworkHostPattern(rawPattern: string): string {
  const trimmed = rawPattern.trim()
  if (!trimmed) throw new Error('Network host pattern cannot be empty.')
  if (trimmed.startsWith('*.')) {
    const suffix = normalizeHostnameStrict(trimmed.slice(2))
    if (DISALLOWED_WILDCARD_SUFFIXES.has(suffix)) {
      throw new Error(
        `Wildcard "*.${suffix}" is too broad; specify a more specific domain or exact host.`
      )
    }
    return `*.${suffix}`
  }
  return normalizeHostnameStrict(trimmed)
}

export function matchesNetworkHostPattern(pattern: string, targetHost: string): boolean {
  const cleanPattern = pattern.trim().toLowerCase().replace(/\.+$/, '')
  const cleanTarget = targetHost.trim().toLowerCase().replace(/\.+$/, '')
  if (!cleanPattern || !cleanTarget) return false
  if (cleanPattern.startsWith('*.')) {
    const dotSuffix = cleanPattern.slice(1) // ".example.com"
    return cleanTarget.length > dotSuffix.length && cleanTarget.endsWith(dotSuffix)
  }
  return cleanTarget === cleanPattern
}

export function evaluateEgressHost(
  rawHost: string,
  port: number,
  rules: readonly PermissionRule[]
): EgressHostDecision {
  const cleanedRaw = rawHost.trim()
  if (!ALLOWED_EGRESS_PORTS.has(port)) {
    return {
      allowed: false,
      host: cleanedRaw || 'unknown',
      reason: `port ${port} is not allowed (only ports 80 and 443 are permitted)`,
    }
  }
  if (isIpLiteralHost(cleanedRaw)) {
    const unwrapped =
      cleanedRaw.startsWith('[') && cleanedRaw.endsWith(']') ? cleanedRaw.slice(1, -1) : cleanedRaw
    const reason = isPublicIpAddress(unwrapped)
      ? 'raw IP literals are not allowed; use a hostname'
      : 'non-public IP literal blocked (SSRF guard)'
    return { allowed: false, host: unwrapped, reason }
  }

  let normalizedHost: string
  try {
    normalizedHost = normalizeHostnameStrict(cleanedRaw)
  } catch {
    return { allowed: false, host: cleanedRaw || 'unknown', reason: 'invalid hostname' }
  }

  let winner: PermissionRuleAction | null = null
  for (const rule of rules) {
    if (rule.scope !== 'local' || rule.category !== 'network_host') continue
    if (!matchesNetworkHostPattern(rule.pattern, normalizedHost)) continue
    if (winner === null || ACTION_PRECEDENCE[rule.action] > ACTION_PRECEDENCE[winner]) {
      winner = rule.action
      if (winner === 'deny') break
    }
  }

  if (winner === 'deny') {
    return { allowed: false, host: normalizedHost, reason: 'denied by network_host rule' }
  }
  if (winner === 'allow') {
    return { allowed: true, host: normalizedHost, reason: 'allowed by network_host rule' }
  }
  if (winner === 'ask') {
    return {
      allowed: false,
      host: normalizedHost,
      reason: 'network_host ask rules are unsupported; add an Allow rule',
    }
  }
  if (CURATED_EGRESS_ALLOWLIST_SET.has(normalizedHost)) {
    return { allowed: true, host: normalizedHost, reason: 'curated dev-registry allowlist' }
  }
  return { allowed: false, host: normalizedHost, reason: 'not in egress allowlist' }
}
