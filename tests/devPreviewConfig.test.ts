import { describe, expect, it } from 'vitest'
import { checkDevPreviewConfig } from '../daemon/cli/doctorChecks'
import { daemonConfigSchema } from '../daemon/daemonConfigSchema'
import { applyDaemonConfigSet } from '../daemon/daemonConfigSet'

describe('Live Dev Preview daemon config fail-closed validation', () => {
  it('accepts valid remote preview config with distinct previewCfAccessAud and local localhost mode', () => {
    const remote = daemonConfigSchema.safeParse({
      port: 8788,
      localPort: 8789,
      trustProxy: true,
      allowedOrigins: ['https://coca.hbuu.tech'],
      cfAccessTeam: 'myteam.cloudflareaccess.com',
      cfAccessAud: 'aud-coca-main',
      previewPort: 8790,
      previewBaseDomain: 'hbuu.tech',
      previewCfAccessAud: 'aud-preview-only',
    })
    expect(remote.success).toBe(true)

    const local = daemonConfigSchema.safeParse({
      port: 8787,
      previewPort: 8790,
      previewBaseDomain: 'localhost',
    })
    expect(local.success).toBe(true)

    const localWithMainCfAccess = daemonConfigSchema.safeParse({
      port: 8788,
      trustProxy: true,
      allowedOrigins: ['https://coca.hbuu.tech'],
      cfAccessTeam: 'myteam.cloudflareaccess.com',
      cfAccessAud: 'aud-coca-main',
      previewPort: 8790,
      previewBaseDomain: 'localhost',
    })
    expect(localWithMainCfAccess.success).toBe(true)
  })

  it('rejects missing pairs, missing/reused CF Access AUD, port collisions, and allowedOrigins collisions', () => {
    expect(daemonConfigSchema.safeParse({ previewPort: 8790 }).success).toBe(false)
    expect(daemonConfigSchema.safeParse({ previewBaseDomain: 'localhost' }).success).toBe(false)
    // Remote previewBaseDomain without CF Access fails closed.
    expect(
      daemonConfigSchema.safeParse({ previewPort: 8790, previewBaseDomain: 'hbuu.tech' }).success
    ).toBe(false)
    // Reusing main cfAccessAud for preview fails closed.
    expect(
      daemonConfigSchema.safeParse({
        cfAccessTeam: 'myteam.cloudflareaccess.com',
        cfAccessAud: 'same-aud',
        previewPort: 8790,
        previewBaseDomain: 'hbuu.tech',
        previewCfAccessAud: 'same-aud',
      }).success
    ).toBe(false)
    // Port collisions with primary or localPort fail closed.
    expect(
      daemonConfigSchema.safeParse({
        port: 8788,
        previewPort: 8788,
        previewBaseDomain: 'localhost',
      }).success
    ).toBe(false)
    expect(
      daemonConfigSchema.safeParse({
        port: 8788,
        localPort: 8789,
        previewPort: 8789,
        previewBaseDomain: 'localhost',
      }).success
    ).toBe(false)
    // previewBaseDomain matching allowedOrigins hostname or p-<slug>.<baseDomain> fails closed.
    for (const origin of ['https://hbuu.tech', 'https://p-app.hbuu.tech']) {
      expect(
        daemonConfigSchema.safeParse({
          allowedOrigins: [origin],
          cfAccessTeam: 'myteam.cloudflareaccess.com',
          cfAccessAud: 'aud-main',
          previewPort: 8790,
          previewBaseDomain: 'hbuu.tech',
          previewCfAccessAud: 'aud-preview',
        }).success
      ).toBe(false)
    }
    // Wildcards, schemes, and IPs are rejected.
    expect(
      daemonConfigSchema.safeParse({ previewPort: 8790, previewBaseDomain: '*.hbuu.tech' }).success
    ).toBe(false)
    expect(
      daemonConfigSchema.safeParse({ previewPort: 8790, previewBaseDomain: '127.0.0.1' }).success
    ).toBe(false)
  })

  it('supports updating previewPort via applyDaemonConfigSet and warns in doctor when trustProxy is off', () => {
    const updated = applyDaemonConfigSet(
      { previewPort: 8790, previewBaseDomain: 'localhost' },
      'previewPort',
      '8791'
    )
    expect(updated.previewPort).toBe(8791)

    const warn = checkDevPreviewConfig({
      previewPort: 8790,
      previewBaseDomain: 'hbuu.tech',
      cfAccessTeam: 'myteam.cloudflareaccess.com',
      cfAccessAud: 'aud-main',
      previewCfAccessAud: 'aud-preview',
      trustProxy: false,
    })
    expect(warn.status).toBe('warn')
  })
})
