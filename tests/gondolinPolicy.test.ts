import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createHttpHooks,
  HttpRequestBlockedError,
  RealFSProvider,
  ShadowProvider,
} from '@earendil-works/gondolin'
import { afterEach, describe, expect, it } from 'vitest'
import type { PermissionRule } from '../src/lib/permissionTypes'
import {
  computeGondolinAllowedHosts,
  evaluateGondolinRequestUrl,
  isGondolinShadowedVfsPath,
  isMutatingGondolinVfsOp,
  isUnsafeGondolinSymlinkTarget,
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

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('gondolinPolicy VFS shadow, egress rules, and real createHttpHooks isolation', () => {
  it('shadows .git (file/dir/nested/uppercase) and .env* secrets (including nested dirs) while allowing safe templates', async () => {
    for (const shadowed of [
      '/.git',
      '/.GIT',
      '/.git/config',
      '/.git/hooks/pre-commit',
      '/packages/sub/.git',
      '/.env',
      '/.env/secret',
      '/.env.local/token',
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
    // Fail-closed read-only allowlist checks (including camelCase writeFile and POSIX open flags).
    for (const mutating of ['writeFile', 'write_file', 'unlink', 'create', 'setattr', 'unknown']) {
      expect(isMutatingGondolinVfsOp(mutating), mutating).toBe(true)
    }
    expect(isMutatingGondolinVfsOp('open', 'w')).toBe(true)
    expect(isMutatingGondolinVfsOp('open', undefined)).toBe(true)
    expect(isMutatingGondolinVfsOp('open', 0o100)).toBe(true)
    expect(isMutatingGondolinVfsOp('open', 0o1000)).toBe(true)
    expect(isMutatingGondolinVfsOp('open', 0o2000)).toBe(true)
    expect(isMutatingGondolinVfsOp('open', 'r')).toBe(false)
    expect(isMutatingGondolinVfsOp('open', 0)).toBe(false)
    expect(isMutatingGondolinVfsOp('stat')).toBe(false)
    expect(isMutatingGondolinVfsOp('readFile')).toBe(false)

    // Verify real Gondolin ShadowProvider + RealFSProvider shadows .git & .env.local in-process.
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'coca-gondolin-shadow-'))
    tempDirs.push(ws)
    fs.writeFileSync(path.join(ws, '.git'), 'gitdir: /host/.git/worktrees/wt\n', 'utf8')
    fs.writeFileSync(path.join(ws, '.env.local'), 'SECRET=1\n', 'utf8')
    fs.writeFileSync(path.join(ws, '.env.example'), 'SECRET=\n', 'utf8')
    const shadow = new ShadowProvider(new RealFSProvider(ws), {
      shouldShadow: ({ path: vfsPath }) => isGondolinShadowedVfsPath(vfsPath),
    })
    await expect(shadow.stat('/.git')).rejects.toThrow(/ENOENT|ERRNO_2/)
    await expect(shadow.stat('/.env.local')).rejects.toThrow(/ENOENT|ERRNO_2/)
    expect((await shadow.stat('/.env.example')).isFile()).toBe(true)

    // Guest VFS symlink target validation rejects escapes and shadowed targets for both
    // guest-visible (/workspace/...) and mount-relative paths.
    for (const [linkPath, bad] of [
      ['/sub/link', '/etc/passwd'],
      ['/sub/link', '/Users/admin/.aws'],
      ['/sub/link', '../../etc/passwd'],
      ['/sub/link', '/workspace/.git/config'],
      ['/sub/link', '../.env.local'],
      ['/workspace/link', '../secret'],
      ['/workspace/sub/link', '../../etc/passwd'],
      ['/workspace/sub/link', '../.git/hooks/pre-commit'],
    ] as const) {
      expect(isUnsafeGondolinSymlinkTarget(linkPath, bad), `${linkPath} -> ${bad}`).toBe(true)
    }
    expect(isUnsafeGondolinSymlinkTarget('/workspace/sub/link', '/workspace/src/a.ts')).toBe(false)
    expect(isUnsafeGondolinSymlinkTarget('/workspace/sub/link', './sibling.ts')).toBe(false)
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
