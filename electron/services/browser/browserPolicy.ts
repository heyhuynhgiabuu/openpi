/**
 * browserPolicy.ts — pure navigation policy for the in-app Browser tab.
 * No Electron imports: unit-testable in isolation. Every user-facing
 * navigation decision funnels through userNavigationAllowed so the URL bar,
 * the window.open handler and the will-navigate guards share one rule set.
 */

export interface NavigationOk {
  type: 'ok'
  url: string
}

export interface NavigationBlocked {
  type: 'blocked'
  reason: string
}

export type NavigationVerdict = NavigationOk | NavigationBlocked

const IPV4_DOTTED = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
// An explicit scheme means the string contains "scheme://". Bare "name:value"
// (localhost:5173, example.com:8443) is treated as host:port, not a scheme;
// inputs like "javascript:alert(1)" then fail the URL parse anyway (fail closed).
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

function isCanonicalIpv4(host: string): number[] | null {
  const match = IPV4_DOTTED.exec(host)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  if (octets.some((octet) => octet > 255)) return null
  // Reject non-canonical spellings (leading zeros) — fail closed so
  // 010.0.0.1 / 0x7f000001 / 2130706433 never smuggle loopback.
  if (match.slice(1).some((part) => part.length > 1 && part.startsWith('0'))) return null
  return octets
}

/**
 * Loopback hosts the Browser may treat as local services. Canonical forms
 * only — anything ambiguous (integer/hex/octal IPv4, IDN) is NOT loopback.
 */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/\.+$/, '')
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true
  if (normalized === '::1' || normalized === '[::1]') return true
  const octets = isCanonicalIpv4(normalized)
  if (octets !== null) return octets[0] === 127
  return false
}

function looksLoopbackWithoutScheme(input: string): boolean {
  const head = input.split('/')[0].split('?')[0]
  const host = head.startsWith('[') ? head.slice(0, head.indexOf(']') + 1) : head.split(':')[0]
  return isLoopbackHost(host)
}

/**
 * Decide whether the user may navigate the guest view to `input`.
 * http/https only, no userinfo, no empty host. Bare input without a scheme
 * is prefixed: loopback-looking targets get http:// (dev servers), anything
 * else https://.
 */
export function userNavigationAllowed(input: string): NavigationVerdict {
  const trimmed = input.trim()
  if (!trimmed) return { type: 'blocked', reason: 'Enter an address to navigate to.' }

  let candidate = trimmed
  if (!SCHEME_PREFIX.test(candidate)) {
    candidate = `${looksLoopbackWithoutScheme(candidate) ? 'http' : 'https'}://${candidate}`
  }

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return { type: 'blocked', reason: `"${trimmed}" is not a valid address.` }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { type: 'blocked', reason: `Protocol ${parsed.protocol} is not allowed.` }
  }
  if (parsed.username || parsed.password) {
    return { type: 'blocked', reason: 'Addresses with embedded credentials are not allowed.' }
  }
  if (!parsed.hostname) {
    return { type: 'blocked', reason: `"${trimmed}" has no host.` }
  }
  return { type: 'ok', url: parsed.href }
}
