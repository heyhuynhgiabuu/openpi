import {
  isPublicIpv4Octets,
  isPublicIpv6Words,
  parseCanonicalIpv4,
  parseIpv6Words,
} from './egressIpGuard'

function isAllowedSearxngIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets
  if (a === 0) return false // 0.0.0.0/8
  if (a === 169 && b === 254) return false // 169.254.0.0/16 (link-local / cloud IMDS)
  if (a === 127) return true // loopback (self-hosted local SearXNG)
  if (a === 10) return true // RFC 1918
  if (a === 172 && b >= 16 && b <= 31) return true // RFC 1918
  if (a === 192 && b === 168) return true // RFC 1918
  return isPublicIpv4Octets(octets)
}

function isAllowedSearxngIpv6Words(w: readonly number[]): boolean {
  if (w.length !== 8) return false
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
    return isAllowedSearxngIpv4([
      (w[6] >>> 8) & 0xff,
      w[6] & 0xff,
      (w[7] >>> 8) & 0xff,
      w[7] & 0xff,
    ])
  }
  // ::1 loopback
  if (
    w[0] === 0 &&
    w[1] === 0 &&
    w[2] === 0 &&
    w[3] === 0 &&
    w[4] === 0 &&
    w[5] === 0 &&
    w[6] === 0 &&
    w[7] === 1
  ) {
    return true
  }
  // fc00::/7 Unique Local Address (private LAN)
  if ((w[0] & 0xfe00) === 0xfc00) return true
  // Explicitly blocks fe80::/10 link-local, ::, multicast ff00::/8, reserved prefixes.
  return isPublicIpv6Words(w)
}

/**
 * Validate an IP literal for a user-configured SearXNG endpoint: allows public IPs,
 * loopback, and private RFC1918/ULA LAN addresses while blocking IMDS (`169.254/16`),
 * `0.0.0.0/8`, link-local (`fe80::/10`), multicast, reserved prefixes, and zone IDs.
 */
export function isAllowedSearxngIp(rawIp: string): boolean {
  const trimmed = rawIp.trim()
  if (!trimmed || trimmed.includes('%')) return false
  const v4 = parseCanonicalIpv4(trimmed)
  if (v4) return isAllowedSearxngIpv4(v4)
  const v6 = parseIpv6Words(trimmed)
  if (v6) return isAllowedSearxngIpv6Words(v6)
  return false
}

export function validateSearxngUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('SearXNG base URL is required.')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Enter a valid http:// or https:// SearXNG base URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('SearXNG URL must use http:// or https://.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('SearXNG URL must not include embedded credentials.')
  }
  if (parsed.hostname.includes('%') || /%25/i.test(parsed.hostname)) {
    throw new Error('SearXNG URL must not contain IPv6 zone IDs.')
  }
  if (parsed.port !== '') {
    const port = Number(parsed.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('SearXNG URL port must be between 1 and 65535.')
    }
  }
  if (!parsed.hostname) throw new Error('SearXNG URL must include a hostname.')
  const rawHost = parsed.hostname.startsWith('[') ? parsed.hostname.slice(1, -1) : parsed.hostname
  if (parsed.hostname.includes(':') || parseCanonicalIpv4(rawHost) !== null) {
    if (!isAllowedSearxngIp(rawHost)) {
      throw new Error(`SearXNG IP address "${rawHost}" is not allowed (IMDS/link-local/reserved).`)
    }
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${normalizedPath}`
}
