import { createHttpHooks, HttpRequestBlockedError } from '@earendil-works/gondolin'
import { describe, expect, it } from 'vitest'
import type { PermissionRule } from '../src/lib/permissionTypes'
import {
  computeGondolinAllowedHosts,
  evaluateGondolinRequestUrl,
  isGondolinShadowedVfsPath,
  isMutatingGondolinVfsOp,
  scopeSecretsToAllowedEgress,
} from '../server/pi/durable/gondolinPolicy'

function makeRule(action: 'allow' | 'deny', pattern: string): PermissionRule {
  return {
    id: `r-${action}-${pattern}`,
    scope: 'local',
    category: 'network_host',
    action,
    pattern,
    createdAt: new Date().toISOString(),
  }
}

describe('gondolinPolicy VFS shadow, egress rules, and real createHttpHooks isolation', () => {
  it('shadows .git (file/dir/nested/uppercase) and .env* secrets while allowing safe templates', () => {
    for (const shadowed of [
      '/.git',
      '/.GIT',
      '/.git/config',
      '/.git/hooks/pre-commit',
      '/packages/sub/.git',
      '/.env',
      '/.ENV.local',
      '/apps/web/.env.production',
    ]) {
      expect(isGondolinShadowedVfsPath(shadowed), shadowed).toBe(true)
    }
    for (const visible of [
      '/src/index.ts',
      '/.env.example',
      '/.env.sample',
      '/.env.template',
      '/.env.dist',
      '/README.md',
    ]) {
      expect(isGondolinShadowedVfsPath(visible), visible).toBe(false)
    }
    expect(isMutatingGondolinVfsOp('write_file')).toBe(true)
    expect(isMutatingGondolinVfsOp('unlink')).toBe(true)
    expect(isMutatingGondolinVfsOp('open', 'w')).toBe(true)
    expect(isMutatingGondolinVfsOp('open', 'r')).toBe(false)
    expect(isMutatingGondolinVfsOp('stat')).toBe(false)
  })

  it('enforces curated allowlist, explicit Allow/Deny rules, and never lets secret hosts bypass egress', () => {
    const denyGithub = [makeRule('deny', 'api.github.com'), makeRule('allow', 'api.custom.dev')]
    const allowed = computeGondolinAllowedHosts(denyGithub)
    expect(allowed).not.toContain('api.github.com')
    expect(allowed).toContain('registry.npmjs.org')
    expect(allowed).toContain('api.custom.dev')

    expect(evaluateGondolinRequestUrl('https://registry.npmjs.org/pkg', denyGithub)).toBe(true)
    expect(evaluateGondolinRequestUrl('https://api.custom.dev/v1', denyGithub)).toBe(true)
    expect(evaluateGondolinRequestUrl('https://api.github.com/user', denyGithub)).toBe(false)
    expect(evaluateGondolinRequestUrl('https://evil.example/exfil', denyGithub)).toBe(false)
    expect(evaluateGondolinRequestUrl('http://127.0.0.1:8787/api/health', denyGithub)).toBe(false)
    expect(evaluateGondolinRequestUrl('https://api.custom.dev:8443/v1', denyGithub)).toBe(false)

    const scoped = scopeSecretsToAllowedEgress(
      {
        GH: { hosts: ['api.github.com', 'api.custom.dev'], value: 'secret-val' },
      },
      denyGithub
    )
    expect(scoped.GH?.hosts).toEqual(['api.custom.dev'])
  })

  it('proves real Gondolin createHttpHooks exposes only placeholders, injects only on allowed hosts, and blocks SSRF/cross-host leaks', async () => {
    const realSecret = 'ghp_real_never_enters_guest_987654321'
    const rules = [makeRule('allow', 'api.github.com')]
    const scopedSecrets = scopeSecretsToAllowedEgress(
      { GITHUB_TOKEN: { hosts: ['api.github.com'], value: realSecret } },
      rules
    )
    const { httpHooks, env } = createHttpHooks({
      allowedHosts: computeGondolinAllowedHosts(rules),
      blockInternalRanges: true,
      secrets: scopedSecrets,
      secretPlaceholderMode: 'unique',
      replaceSecretsInQuery: false,
      isRequestAllowed: (req) => evaluateGondolinRequestUrl(req.url, rules),
    })

    // 1. Guest env contains ONLY placeholder token — never the real secret.
    const placeholder = env.GITHUB_TOKEN
    expect(placeholder).toBeDefined()
    expect(placeholder).not.toBe(realSecret)
    expect(JSON.stringify(env)).not.toContain(realSecret)

    // 2. Allowed host receives real secret via host-side substitution.
    const allowedReq = new Request('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${placeholder}` },
    })
    expect(await httpHooks.isRequestAllowed?.(allowedReq)).toBe(true)
    const rewritten = (await httpHooks.onRequest?.(allowedReq)) as Request
    expect(rewritten.headers.get('authorization')).toBe(`Bearer ${realSecret}`)

    // 3. Sending placeholder to a different allowed host (e.g. registry.npmjs.org) is blocked.
    const wrongHostReq = new Request('https://registry.npmjs.org/pkg', {
      headers: { Authorization: `Bearer ${placeholder}` },
    })
    await expect(httpHooks.onRequest?.(wrongHostReq)).rejects.toBeInstanceOf(
      HttpRequestBlockedError
    )

    // 4. Disallowed host fails closed.
    const evilReq = new Request('https://evil.example/steal')
    expect(await httpHooks.isRequestAllowed?.(evilReq)).toBe(false)

    // 5. Internal IP ranges (loopback, IMDS, IPv4-mapped IPv6) fail closed.
    expect(
      await httpHooks.isIpAllowed?.({
        hostname: 'api.github.com',
        ip: '127.0.0.1',
        family: 4,
        port: 443,
        protocol: 'https',
      })
    ).toBe(false)
    expect(
      await httpHooks.isIpAllowed?.({
        hostname: 'api.github.com',
        ip: '169.254.169.254',
        family: 4,
        port: 443,
        protocol: 'https',
      })
    ).toBe(false)
    expect(
      await httpHooks.isIpAllowed?.({
        hostname: 'api.github.com',
        ip: '::ffff:127.0.0.1',
        family: 6,
        port: 443,
        protocol: 'https',
      })
    ).toBe(false)
  })
})
