/**
 * Pure URL & OAuth eligibility helpers shared by MCP OAuth store, manager, and status inspector.
 * Zero `electron` imports.
 */

export function canonicalMcpServerUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin === 'null') {
      return null
    }
    return parsed.href
  } catch {
    return null
  }
}

export function hasStaticAuthorizationHeader(headers?: Record<string, string>): boolean {
  if (!headers) return false
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'authorization' && value.trim().length > 0) return true
  }
  return false
}

export function isOAuthEligibleHttpServer(server: {
  oauth?: unknown
  headers?: Record<string, string>
}): boolean {
  return server.oauth !== undefined || !hasStaticAuthorizationHeader(server.headers)
}

export function isSafeOAuthAuthorizationUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username || parsed.password) return false
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:') {
      return (
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '::1' ||
        parsed.hostname === '[::1]'
      )
    }
    return false
  } catch {
    return false
  }
}
