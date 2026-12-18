import dns from 'node:dns'
import type { LookupAddress } from 'node:dns'
import net from 'node:net'

export class EgressSsrfError extends Error {
  readonly host: string
  readonly address: string

  constructor(host: string, address: string, detail: string) {
    super(detail)
    this.name = 'EgressSsrfError'
    this.host = host
    this.address = address
  }
}

const IPV4_DECIMAL_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const HEX_GROUP_RE = /^[0-9a-fA-F]{1,4}$/

export function parseCanonicalIpv4(raw: string): [number, number, number, number] | null {
  const match = IPV4_DECIMAL_RE.exec(raw)
  if (!match) return null
  const parts = [match[1], match[2], match[3], match[4]]
  if (parts.some((p) => p.length > 1 && p.startsWith('0'))) return null
  const octets = parts.map(Number)
  if (octets.some((n) => n < 0 || n > 255)) return null
  return [octets[0], octets[1], octets[2], octets[3]]
}

export function isPublicIpv4Octets(octets: readonly [number, number, number, number]): boolean {
  const [a, b, c] = octets
  if (a === 0) return false // 0.0.0.0/8
  if (a === 10) return false // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return false // 100.64.0.0/10 (CGNAT)
  if (a === 127) return false // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return false // 169.254.0.0/16 (link-local / cloud IMDS)
  if (a === 172 && b >= 16 && b <= 31) return false // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return false // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return false // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return false // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return false // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return false // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return false // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  return true
}

function parseIpv6Half(side: string, allowEmbeddedIpv4: boolean): number[] | null {
  if (!side) return []
  const tokens = side.split(':')
  const words: number[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token.includes('.')) {
      if (!allowEmbeddedIpv4 || i !== tokens.length - 1) return null
      const v4 = parseCanonicalIpv4(token)
      if (!v4) return null
      words.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      continue
    }
    if (!HEX_GROUP_RE.test(token)) return null
    words.push(Number.parseInt(token, 16))
  }
  return words
}

export function parseIpv6Words(raw: string): number[] | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('%')) return null
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  if (!inner.includes(':') || inner.includes(':::')) return null

  const halves = inner.split('::')
  if (halves.length > 2) return null

  if (halves.length === 1) {
    const words = parseIpv6Half(halves[0], true)
    return words && words.length === 8 ? words : null
  }

  const left = parseIpv6Half(halves[0], false)
  const right = parseIpv6Half(halves[1], true)
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

export function isPublicIpv6Words(w: readonly number[]): boolean {
  if (w.length !== 8) return false
  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> apply full IPv4 SSRF checks
  if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
    return isPublicIpv4Octets([(w[6] >>> 8) & 0xff, w[6] & 0xff, (w[7] >>> 8) & 0xff, w[7] & 0xff])
  }
  // Allowlist IANA Global Unicast (2000::/3) only — fails closed on ::/96, ::ffff:0:0:0/96
  // (SIIT IPv4-translated), 64:ff9b::/96, 100::/64, fc00::/7, fe80::/10, fec0::/10, ff00::/8,
  // and all reserved/unassigned prefixes.
  if ((w[0] & 0xe000) !== 0x2000) return false
  if (w[0] === 0x2001 && w[1] === 0x0000) return false // 2001::/32 Teredo
  if (w[0] === 0x2001 && w[1] === 0x0002 && w[2] === 0x0000) return false // 2001:2::/48 BMWG
  if (w[0] === 0x2001 && (w[1] & 0xfff0) === 0x0010) return false // 2001:10::/28 ORCHID
  if (w[0] === 0x2001 && (w[1] & 0xfff0) === 0x0020) return false // 2001:20::/28 ORCHIDv2
  if (w[0] === 0x2001 && w[1] === 0x0db8) return false // 2001:db8::/32 documentation
  if (w[0] === 0x2002) return false // 2002::/16 6to4
  if (w[0] === 0x3fff && (w[1] & 0xf000) === 0x0000) return false // 3fff::/20 documentation (RFC 9637)
  return true
}

export function isPublicIpAddress(rawIp: string): boolean {
  const trimmed = rawIp.trim()
  if (!trimmed || trimmed.includes('%')) return false
  const v4 = parseCanonicalIpv4(trimmed)
  if (v4) return isPublicIpv4Octets(v4)
  const v6 = parseIpv6Words(trimmed)
  if (v6) return isPublicIpv6Words(v6)
  return false
}

/**
 * Detect canonical and non-canonical IP literals (IPv4 dotted, octal/hex/integer,
 * and IPv6 raw/bracketed/zoned) so raw IPs cannot bypass hostname allowlisting.
 */
export function isIpLiteralHost(rawHost: string): boolean {
  const trimmed = rawHost.trim()
  if (!trimmed) return false
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  if (inner.includes(':') || inner.includes('%')) return true
  if (net.isIP(inner) !== 0) return true
  if (parseCanonicalIpv4(inner) !== null) return true
  try {
    const parsedHost = new URL(`https://${inner}`).hostname
    if (parsedHost.startsWith('[') || net.isIP(parsedHost) !== 0) return true
  } catch {
    // invalid URL host will be rejected downstream by hostname validation
  }
  return false
}

export type HostLookupFn = (host: string) => Promise<readonly LookupAddress[]>

export async function resolveAndValidatePublicHost(
  host: string,
  lookupFn?: HostLookupFn
): Promise<LookupAddress[]> {
  const resolved = lookupFn
    ? [...(await lookupFn(host))]
    : await dns.promises.lookup(host, { all: true, verbatim: true })
  if (resolved.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${host}`)
  }
  for (const entry of resolved) {
    if (!isPublicIpAddress(entry.address)) {
      throw new EgressSsrfError(host, entry.address, `resolved to non-public IP ${entry.address}`)
    }
  }
  return resolved
}

/**
 * Custom `net.LookupFunction` backed by pre-validated DNS records. Prevents DNS rebinding
 * between policy evaluation and socket connect while preserving Node Happy Eyeballs
 * (`autoSelectFamily: true`, which invokes lookup with `{ all: true }`).
 */
export function createPinnedLookup(addresses: readonly LookupAddress[]): net.LookupFunction {
  const pinned = addresses.map((entry) => ({ address: entry.address, family: entry.family }))
  return ((_hostname: string, optionsOrCb: unknown, maybeCb?: unknown): void => {
    const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb) as (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
    const opts =
      typeof optionsOrCb === 'object' && optionsOrCb !== null
        ? (optionsOrCb as { all?: boolean; family?: number | string })
        : undefined
    const requestedFamily =
      opts?.family === 4 || opts?.family === 'IPv4'
        ? 4
        : opts?.family === 6 || opts?.family === 'IPv6'
          ? 6
          : 0
    const filtered =
      requestedFamily === 0 ? pinned : pinned.filter((entry) => entry.family === requestedFamily)

    if (opts?.all) {
      if (filtered.length === 0) {
        const err: NodeJS.ErrnoException = new Error('No pinned address for requested family')
        err.code = 'ENOTFOUND'
        cb(err, [])
        return
      }
      cb(
        null,
        filtered.map((entry) => ({ address: entry.address, family: entry.family }))
      )
      return
    }
    const first = filtered[0]
    if (!first) {
      const err: NodeJS.ErrnoException = new Error('No pinned address available')
      err.code = 'ENOTFOUND'
      cb(err, '', 0)
      return
    }
    cb(null, first.address, first.family)
  }) as net.LookupFunction
}
