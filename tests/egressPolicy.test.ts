import { describe, expect, it } from 'vitest'
import {
  EgressSsrfError,
  isIpLiteralHost,
  isPublicIpAddress,
  resolveAndValidatePublicHost,
} from '../electron/services/egressIpGuard'
import {
  evaluateEgressHost,
  matchesNetworkHostPattern,
  matchesNoProxy,
  normalizeNetworkHostPattern,
  parseUpstreamProxyFromEnv,
} from '../electron/services/egressPolicy'
import type { PermissionRule } from '../src/lib/permissionTypes'

function netRule(
  action: 'allow' | 'ask' | 'deny',
  pattern: string,
  scope: 'local' | 'remote' = 'local'
): PermissionRule {
  return {
    id: `r-${action}-${pattern}`,
    scope,
    category: 'network_host',
    action,
    pattern,
    createdAt: '2026-12-18T00:00:00Z',
  }
}

describe('egressIpGuard IANA SSRF validation', () => {
  it('blocks all non-public IPv4 and IPv6 ranges and allows public IPs', () => {
    const blocked = [
      '0.0.0.0',
      '0.1.2.3',
      '10.0.0.1',
      '10.255.255.254',
      '100.64.0.1',
      '100.127.255.254',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.0.0.1',
      '192.0.2.1',
      '192.88.99.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.19.255.254',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
      '010.0.0.1',
      '::',
      '::1',
      '::127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.1',
      '::ffff:192.168.0.1',
      '::ffff:7f00:1',
      '::ffff:0:127.0.0.1',
      '::ffff:0:169.254.169.254',
      '0:0:0:1::1',
      '8000::1',
      '3fff::1',
      '2001:10::1',
      '2001:20::1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::93.184.216.34',
      '64:ff9b:1::1',
      '100::1',
      '2001::1',
      '2001:2::1',
      '2001:db8::1',
      '2002:c000:0201::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fe80::1%en0',
      'fec0::1',
      'ff02::1',
    ]
    for (const ip of blocked) {
      expect(isPublicIpAddress(ip), `expected ${ip} to be blocked`).toBe(false)
    }

    const allowed = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '100.63.255.254',
      '100.128.0.1',
      '172.15.255.254',
      '172.32.0.1',
      '::ffff:93.184.216.34',
      '2606:2800:220:1:248:1893:25c8:1946',
      '2606:4700:4700::1111',
    ]
    for (const ip of allowed) {
      expect(isPublicIpAddress(ip), `expected ${ip} to be public`).toBe(true)
    }
  })

  it('detects canonical, octal, integer, hex, and IPv6 literal hosts', () => {
    for (const lit of [
      '127.0.0.1',
      '169.254.169.254',
      '93.184.216.34',
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '127.1',
      '[::1]',
      '::1',
      '[fe80::1%en0]',
    ]) {
      expect(isIpLiteralHost(lit), `expected ${lit} to be IP literal`).toBe(true)
    }
    expect(isIpLiteralHost('registry.npmjs.org')).toBe(false)
    expect(isIpLiteralHost('api.github.com')).toBe(false)
  })

  it('rejects DNS responses containing any non-public IP (dual-stack SSRF)', async () => {
    await expect(
      resolveAndValidatePublicHost('dual.example.com', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '::ffff:169.254.169.254', family: 6 },
      ])
    ).rejects.toBeInstanceOf(EgressSsrfError)

    const ok = await resolveAndValidatePublicHost('good.example.com', async () => [
      { address: '93.184.216.34', family: 4 },
    ])
    expect(ok).toEqual([{ address: '93.184.216.34', family: 4 }])
  })
})

describe('egressPolicy host normalization, matching, and upstream proxy parsing', () => {
  it('validates and normalizes network_host rules strictly', () => {
    expect(normalizeNetworkHostPattern('API.Stripe.COM.')).toBe('api.stripe.com')
    expect(normalizeNetworkHostPattern('*.Npmjs.ORG')).toBe('*.npmjs.org')

    const invalid = [
      '',
      'localhost',
      'intranet',
      'https://api.stripe.com',
      'api.stripe.com/v1',
      'api.stripe.com:443',
      'user@api.stripe.com',
      '127.0.0.1',
      '93.184.216.34',
      '[::1]',
      '*',
      '*.com',
      '*.co.uk',
      '*.co.nz',
      '*.com.mx',
      '*.github.io',
      '*.fly.dev',
      '*.vercel.app',
      '*.s3.amazonaws.com',
      '*api.example.com',
      'a.*.example.com',
    ]
    for (const bad of invalid) {
      expect(() => normalizeNetworkHostPattern(bad), `expected "${bad}" to throw`).toThrow()
    }
  })

  it('matches subdomain wildcards strictly without matching apex or suffix collisions', () => {
    expect(matchesNetworkHostPattern('*.example.com', 'api.example.com')).toBe(true)
    expect(matchesNetworkHostPattern('*.example.com', 'a.b.example.com')).toBe(true)
    expect(matchesNetworkHostPattern('*.example.com', 'example.com')).toBe(false)
    expect(matchesNetworkHostPattern('*.example.com', 'evilexample.com')).toBe(false)
    expect(matchesNetworkHostPattern('api.example.com', 'API.EXAMPLE.COM.')).toBe(true)
  })

  it('enforces curated allowlist, rule precedence (deny > allow), port 80/443, and IP literal blocks', () => {
    expect(evaluateEgressHost('registry.npmjs.org', 443, []).allowed).toBe(true)
    expect(evaluateEgressHost('index.crates.io', 443, []).allowed).toBe(true)
    expect(evaluateEgressHost('sum.golang.org', 80, []).allowed).toBe(true)
    expect(evaluateEgressHost('evil.example.com', 443, []).allowed).toBe(false)

    // Explicit deny overrides curated allowlist and explicit allow
    const denyNpm = evaluateEgressHost('registry.npmjs.org', 443, [
      netRule('allow', 'registry.npmjs.org'),
      netRule('deny', 'registry.npmjs.org'),
    ])
    expect(denyNpm.allowed).toBe(false)

    // Explicit allow unlocks custom host; remote-scoped rule is ignored
    expect(
      evaluateEgressHost('api.stripe.com', 443, [netRule('allow', 'api.stripe.com', 'remote')])
        .allowed
    ).toBe(false)
    expect(
      evaluateEgressHost('api.stripe.com', 443, [netRule('allow', '*.stripe.com')]).allowed
    ).toBe(true)

    // Unsupported ask rules fail closed
    expect(
      evaluateEgressHost('api.stripe.com', 443, [netRule('ask', 'api.stripe.com')]).allowed
    ).toBe(false)

    // Non-80/443 ports and IP literals always blocked
    expect(evaluateEgressHost('github.com', 22, []).allowed).toBe(false)
    expect(evaluateEgressHost('169.254.169.254', 80, []).allowed).toBe(false)
    expect(evaluateEgressHost('93.184.216.34', 443, []).allowed).toBe(false)
  })

  it('parses corporate HTTP upstream proxy env safely, blocks self-loops, and fails closed on socks5', () => {
    const parsed = parseUpstreamProxyFromEnv(
      {
        HTTP_PROXY: 'http://alice:s3cr3t@proxy.corp.local:8080',
        HTTPS_PROXY: 'http://proxy.corp.local:8443',
        NO_PROXY: 'internal.corp,.example.org:443',
      },
      45000
    )
    expect(parsed.httpUnsupportedReason).toBeUndefined()
    expect(parsed.httpsUnsupportedReason).toBeUndefined()
    expect(parsed.http).toEqual({
      hostname: 'proxy.corp.local',
      port: 8080,
      proxyAuthorization: `Basic ${Buffer.from('alice:s3cr3t').toString('base64')}`,
    })
    expect(parsed.https).toEqual({
      hostname: 'proxy.corp.local',
      port: 8443,
      proxyAuthorization: null,
    })
    expect(matchesNoProxy('sub.internal.corp', 443, parsed.noProxy)).toBe(true)
    expect(matchesNoProxy('a.example.org', 443, parsed.noProxy)).toBe(true)
    expect(matchesNoProxy('a.example.org', 80, parsed.noProxy)).toBe(false)

    const selfLoop = parseUpstreamProxyFromEnv({ HTTP_PROXY: 'http://127.0.0.1:45000' }, 45000)
    expect(selfLoop.http).toBeNull()
    expect(selfLoop.warnings[0]).toContain('45000')

    const socks = parseUpstreamProxyFromEnv(
      { HTTPS_PROXY: 'socks5://user:topsecret@proxy.corp.local:1080' },
      45000
    )
    expect(socks.httpsUnsupportedReason).toContain('socks5:')
    expect(socks.httpsUnsupportedReason).not.toContain('topsecret')
    expect(socks.warnings.join(' ')).not.toContain('topsecret')

    // Valid HTTP/HTTPS proxies are NOT blocked by an unsupported ALL_PROXY, and malformed % credentials do not throw.
    const mixed = parseUpstreamProxyFromEnv(
      {
        HTTP_PROXY: 'http://user%ZZ:pass%99@proxy.corp.local:8080',
        HTTPS_PROXY: 'http://proxy.corp.local:8443',
        ALL_PROXY: 'socks5://proxy.corp.local:1080',
      },
      45000
    )
    expect(mixed.httpUnsupportedReason).toBeUndefined()
    expect(mixed.httpsUnsupportedReason).toBeUndefined()
    expect(mixed.http?.proxyAuthorization).toBe(
      `Basic ${Buffer.from('user%ZZ:pass%99').toString('base64')}`
    )
    expect(mixed.https?.port).toBe(8443)
  })
})
