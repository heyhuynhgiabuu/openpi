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
  'github.io',
  'gitlab.io',
  'bitbucket.io',
  'githubusercontent.com',
  'pages.dev',
  'workers.dev',
  'r2.dev',
  'vercel.app',
  'now.sh',
  'netlify.app',
  'netlify.com',
  'herokuapp.com',
  'herokudns.com',
  'cloudfront.net',
  's3.amazonaws.com',
  'amazonaws.com',
  'execute-api.amazonaws.com',
  'azurewebsites.net',
  'azureedge.net',
  'blob.core.windows.net',
  'cloudapp.azure.com',
  'googleapis.com',
  'storage.googleapis.com',
  'appspot.com',
  'run.app',
  'cloudfunctions.net',
  'web.app',
  'firebaseapp.com',
  'fly.dev',
  'onrender.com',
  'railway.app',
  'replit.dev',
  'repl.co',
  'ngrok.io',
  'ngrok-free.app',
  'trycloudflare.com',
  'surge.sh',
  'glitch.me',
  'deno.dev',
  'fastly.net',
  'akamaiedge.net',
  'edgekey.net',
  'digitaloceanspaces.com',
  'ondigitalocean.app',
  'b-cdn.net',
])

/** Standard second-level registry labels under 2-letter ccTLDs (e.g. `co.nz`, `com.au`, `org.uk`). */
const CCTLD_PUBLIC_SLDS: ReadonlySet<string> = new Set([
  'co',
  'com',
  'org',
  'net',
  'gov',
  'govt',
  'gouv',
  'edu',
  'ac',
  'mil',
  'go',
  'or',
  'ne',
  'gr',
  'lg',
  'id',
  'me',
  'nom',
  'plc',
  'ltd',
  'sch',
  'nhs',
  'mod',
  'nic',
  'gen',
  'ind',
  'firm',
  'info',
  'web',
  'biz',
  'pro',
  'int',
  'asn',
  'geek',
  'kiwi',
  'school',
])

function isBroadPublicSuffix(suffix: string): boolean {
  if (DISALLOWED_WILDCARD_SUFFIXES.has(suffix)) return true
  const labels = suffix.split('.')
  if (labels.length === 2 && labels[1].length === 2 && CCTLD_PUBLIC_SLDS.has(labels[0])) {
    return true
  }
  return false
}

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
    if (isBroadPublicSuffix(suffix)) {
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
