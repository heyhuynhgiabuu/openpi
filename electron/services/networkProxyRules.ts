/**
 * Pure environment-to-Chromium proxy rule translator (zero `electron` imports).
 *
 * Security invariants:
 * - Never includes raw proxy URLs or embedded credentials (`user:pass@`) in rules,
 *   warnings, or diagnostics.
 * - Rejects control characters (`\r`, `\n`, `\0`) in env values.
 * - Always includes loopback entries in `proxyBypassRules` so local OAuth callbacks,
 *   local MCP servers, and local model endpoints never traverse a corporate proxy.
 */

export type ProxyConfigSpec =
  | { mode: 'system' }
  | { mode: 'direct' }
  | { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string }

export interface NetworkProxyStatus {
  mode: 'system' | 'direct' | 'fixed_servers'
  proxyRules: string | null
  proxyBypassRules: string | null
  envSources: string[]
  warnings: string[]
}

export interface ResolvedNetworkProxy {
  config: ProxyConfigSpec
  status: NetworkProxyStatus
}

const CONTROL_CHAR_RE = /[\r\n\0]/
const ALLOWED_PROXY_PROTOCOLS: ReadonlySet<string> = new Set([
  'http:',
  'https:',
  'socks4:',
  'socks5:',
])
const LOOPBACK_BYPASS_ENTRIES = ['<local>', 'localhost', '127.0.0.1', '[::1]'] as const

interface EnvLookup {
  key: string
  value: string
}

function readProxyEnv(
  env: NodeJS.ProcessEnv,
  lowerKey: string,
  upperKey: string,
  warnings: string[],
  envSources: string[]
): EnvLookup | null {
  const candidates: Array<[string, string | undefined]> = [
    [lowerKey, env[lowerKey]],
    [upperKey, env[upperKey]],
  ]
  for (const [key, raw] of candidates) {
    if (raw === undefined) continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (CONTROL_CHAR_RE.test(trimmed)) {
      warnings.push(`Ignored ${key}: value contains control characters.`)
      return null
    }
    envSources.push(key)
    return { key, value: trimmed }
  }
  return null
}

function isIpOrCidrOrWildcard(token: string): boolean {
  if (token.startsWith('*.') || token.includes('/') || token.startsWith('[')) return true
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(token)) return true
  if (token.includes(':') && token.indexOf(':') !== token.lastIndexOf(':')) return true
  return false
}

function sanitizeNoProxyToken(rawToken: string): string | null {
  let token = rawToken.trim().toLowerCase()
  if (!token) return null
  if (token === '*') return '*'
  const schemeIdx = token.indexOf('://')
  if (schemeIdx !== -1) token = token.slice(schemeIdx + 3)
  const atIdx = token.lastIndexOf('@')
  if (atIdx !== -1) token = token.slice(atIdx + 1)
  const slashIdx = token.indexOf('/')
  if (
    slashIdx !== -1 &&
    !/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(token) &&
    !token.includes(':')
  ) {
    token = token.slice(0, slashIdx)
  }
  token = token.trim()
  return token || null
}

function buildBypassRules(noProxyRaw: string | null): { directAll: boolean; rules: string } {
  const entries = new Set<string>(LOOPBACK_BYPASS_ENTRIES)
  if (!noProxyRaw) return { directAll: false, rules: [...entries].join(',') }

  for (const rawPart of noProxyRaw.split(/[,\s]+/)) {
    const token = sanitizeNoProxyToken(rawPart)
    if (!token) continue
    if (token === '*') return { directAll: true, rules: '*' }
    if (isIpOrCidrOrWildcard(token)) {
      entries.add(token)
      continue
    }
    const bare = token.replace(/^\.+/, '')
    if (!bare) continue
    entries.add(bare)
    entries.add(`.${bare}`)
  }
  return { directAll: false, rules: [...entries].join(',') }
}

interface ParsedProxyResult {
  rule: string | null
  hasEmbeddedCredentials: boolean
}

function parseProxyUrl(entry: EnvLookup | null, warnings: string[]): ParsedProxyResult {
  if (!entry) return { rule: null, hasEmbeddedCredentials: false }
  let normalized = entry.value
  if (!normalized.includes('://')) {
    normalized = `http://${normalized}`
  } else {
    normalized = normalized
      .replace(/^socks5h:\/\//i, 'socks5://')
      .replace(/^socks4a:\/\//i, 'socks4://')
  }

  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    warnings.push(`Ignored ${entry.key}: invalid proxy URL.`)
    return { rule: null, hasEmbeddedCredentials: false }
  }

  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    warnings.push(`Ignored ${entry.key}: unsupported proxy scheme "${parsed.protocol}".`)
    return { rule: null, hasEmbeddedCredentials: false }
  }

  if (parsed.username || parsed.password) {
    warnings.push(
      `Embedded credentials in ${entry.key} are unsupported for Electron fetch; falling back to system proxy settings.`
    )
    return { rule: null, hasEmbeddedCredentials: true }
  }

  if (!parsed.hostname) {
    warnings.push(`Ignored ${entry.key}: missing proxy hostname.`)
    return { rule: null, hasEmbeddedCredentials: false }
  }

  const hostPort = parsed.host
  const rule = parsed.protocol === 'http:' ? hostPort : `${parsed.protocol}//${hostPort}`
  return { rule, hasEmbeddedCredentials: false }
}

/**
 * Translate standard proxy environment variables into a Chromium `ProxyConfig`
 * and a redacted `NetworkProxyStatus` suitable for startup logs and diagnostics.
 */
export function resolveNetworkProxyFromEnv(
  env: NodeJS.ProcessEnv = process.env
): ResolvedNetworkProxy {
  const warnings: string[] = []
  const envSources: string[] = []

  const noProxyEntry = readProxyEnv(env, 'no_proxy', 'NO_PROXY', warnings, envSources)
  const bypass = buildBypassRules(noProxyEntry?.value ?? null)
  if (bypass.directAll) {
    return {
      config: { mode: 'direct' },
      status: {
        mode: 'direct',
        proxyRules: null,
        proxyBypassRules: '*',
        envSources,
        warnings,
      },
    }
  }

  const httpEntry = readProxyEnv(env, 'http_proxy', 'HTTP_PROXY', warnings, envSources)
  const httpsEntry = readProxyEnv(env, 'https_proxy', 'HTTPS_PROXY', warnings, envSources)
  const allEntry = readProxyEnv(env, 'all_proxy', 'ALL_PROXY', warnings, envSources)

  const httpParsed = parseProxyUrl(httpEntry, warnings)
  const httpsParsed = parseProxyUrl(httpsEntry, warnings)
  const allParsed = parseProxyUrl(allEntry, warnings)

  if (
    httpParsed.hasEmbeddedCredentials ||
    httpsParsed.hasEmbeddedCredentials ||
    allParsed.hasEmbeddedCredentials
  ) {
    return {
      config: { mode: 'system' },
      status: {
        mode: 'system',
        proxyRules: null,
        proxyBypassRules: null,
        envSources,
        warnings,
      },
    }
  }

  const effectiveHttp = httpParsed.rule ?? allParsed.rule
  const effectiveHttps = httpsParsed.rule ?? allParsed.rule

  const ruleParts: string[] = []
  if (effectiveHttp) ruleParts.push(`http=${effectiveHttp}`)
  if (effectiveHttps) ruleParts.push(`https=${effectiveHttps}`)

  if (ruleParts.length === 0) {
    return {
      config: { mode: 'system' },
      status: {
        mode: 'system',
        proxyRules: null,
        proxyBypassRules: null,
        envSources,
        warnings,
      },
    }
  }

  const proxyRules = ruleParts.join(';')
  return {
    config: {
      mode: 'fixed_servers',
      proxyRules,
      proxyBypassRules: bypass.rules,
    },
    status: {
      mode: 'fixed_servers',
      proxyRules,
      proxyBypassRules: bypass.rules,
      envSources,
      warnings,
    },
  }
}

/**
 * Redact internal proxy hostnames, ports, and bypass rules before exporting
 * network proxy status into a shareable diagnostics bundle.
 */
export function redactNetworkStatusForDiagnostics(status: NetworkProxyStatus): NetworkProxyStatus {
  return {
    mode: status.mode,
    proxyRules: status.proxyRules ? '[REDACTED]' : null,
    proxyBypassRules:
      status.proxyBypassRules === '*' ? '*' : status.proxyBypassRules ? '[REDACTED]' : null,
    envSources: [...status.envSources],
    warnings: [...status.warnings],
  }
}
