export interface UpstreamProxyEndpoint {
  hostname: string
  port: number
  proxyAuthorization: string | null
}

export interface UpstreamProxyConfig {
  http: UpstreamProxyEndpoint | null
  https: UpstreamProxyEndpoint | null
  noProxy: readonly string[]
  httpUnsupportedReason?: string
  httpsUnsupportedReason?: string
  warnings: string[]
}

function safeDecodeCredential(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function readEnvPair(
  env: NodeJS.ProcessEnv,
  lower: string,
  upper: string
): [string, string] | null {
  for (const key of [lower, upper]) {
    const val = env[key]?.trim()
    if (val) return [key, val]
  }
  return null
}

function isSelfLoopProxy(hostname: string, port: number, selfPort: number): boolean {
  if (port !== selfPort) return false
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]'
}

function parseSingleUpstreamProxy(
  entry: [string, string] | null,
  selfPort: number,
  warnings: string[]
): { endpoint: UpstreamProxyEndpoint | null; unsupportedReason?: string } {
  if (!entry) return { endpoint: null }
  const [key, raw] = entry
  if (/[\r\n\0]/.test(raw)) {
    warnings.push(`Ignored ${key}: contains control characters.`)
    return { endpoint: null }
  }
  const withScheme = raw.includes('://') ? raw : `http://${raw}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    warnings.push(`Ignored ${key}: invalid upstream proxy URL.`)
    return { endpoint: null }
  }
  if (parsed.protocol !== 'http:') {
    const msg = `Upstream ${key} scheme "${parsed.protocol}" is unsupported by the local egress proxy (only http:// corporate proxies can be chained; failing closed).`
    warnings.push(msg)
    return { endpoint: null, unsupportedReason: msg }
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  const port = parsed.port ? Number(parsed.port) : 80
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
    warnings.push(`Ignored ${key}: invalid upstream proxy host or port.`)
    return { endpoint: null }
  }
  if (isSelfLoopProxy(hostname, port, selfPort)) {
    warnings.push(`Ignored ${key}: points to OpenPi egress proxy port ${selfPort}.`)
    return { endpoint: null }
  }
  let proxyAuthorization: string | null = null
  if (parsed.username || parsed.password) {
    const user = safeDecodeCredential(parsed.username)
    const pass = safeDecodeCredential(parsed.password)
    proxyAuthorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
  }
  return { endpoint: { hostname, port, proxyAuthorization } }
}

/**
 * Parse startup corporate proxy env vars (`HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`) for
 * upstream chaining. Supports Basic credentials without ever logging raw proxy URLs.
 */
export function parseUpstreamProxyFromEnv(
  env: NodeJS.ProcessEnv,
  selfPort: number
): UpstreamProxyConfig {
  const warnings: string[] = []
  const noProxyRaw = readEnvPair(env, 'no_proxy', 'NO_PROXY')?.[1] ?? ''
  const noProxy = noProxyRaw
    .split(/[,\s]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)

  const httpParsed = parseSingleUpstreamProxy(
    readEnvPair(env, 'http_proxy', 'HTTP_PROXY'),
    selfPort,
    warnings
  )
  const httpsParsed = parseSingleUpstreamProxy(
    readEnvPair(env, 'https_proxy', 'HTTPS_PROXY'),
    selfPort,
    warnings
  )
  const allParsed = parseSingleUpstreamProxy(
    readEnvPair(env, 'all_proxy', 'ALL_PROXY'),
    selfPort,
    warnings
  )
  const httpUnsupportedReason =
    httpParsed.unsupportedReason ?? (httpParsed.endpoint ? undefined : allParsed.unsupportedReason)
  const httpsUnsupportedReason =
    httpsParsed.unsupportedReason ??
    (httpsParsed.endpoint ? undefined : allParsed.unsupportedReason)

  const result: UpstreamProxyConfig = {
    http: httpParsed.endpoint ?? allParsed.endpoint,
    https: httpsParsed.endpoint ?? allParsed.endpoint,
    noProxy,
    warnings,
  }
  if (httpUnsupportedReason) result.httpUnsupportedReason = httpUnsupportedReason
  if (httpsUnsupportedReason) result.httpsUnsupportedReason = httpsUnsupportedReason
  return result
}

export function matchesNoProxy(host: string, port: number, noProxy: readonly string[]): boolean {
  const cleanHost = host.trim().toLowerCase().replace(/\.+$/, '')
  for (const rawEntry of noProxy) {
    if (rawEntry === '*') return true
    const colonIdx = rawEntry.lastIndexOf(':')
    let entryHost = rawEntry
    let entryPort: number | null = null
    if (colonIdx > 0 && !rawEntry.includes(']')) {
      const parsedPort = Number(rawEntry.slice(colonIdx + 1))
      if (Number.isInteger(parsedPort)) {
        entryHost = rawEntry.slice(0, colonIdx)
        entryPort = parsedPort
      }
    }
    if (entryPort !== null && entryPort !== port) continue
    const bare = entryHost.replace(/^\.+/, '')
    if (!bare) continue
    if (cleanHost === bare || cleanHost.endsWith(`.${bare}`)) return true
  }
  return false
}
