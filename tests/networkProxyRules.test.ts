import { describe, expect, it } from 'vitest'
import {
  redactNetworkStatusForDiagnostics,
  resolveNetworkProxyFromEnv,
} from '../electron/services/networkProxyRules'

describe('resolveNetworkProxyFromEnv', () => {
  it('defaults to system proxy mode when no proxy env vars are set', () => {
    const res = resolveNetworkProxyFromEnv({})
    expect(res.config).toEqual({ mode: 'system' })
    expect(res.status).toEqual({
      mode: 'system',
      proxyRules: null,
      proxyBypassRules: null,
      envSources: [],
      warnings: [],
    })
  })

  it('switches to direct mode when NO_PROXY is *', () => {
    const res = resolveNetworkProxyFromEnv({
      HTTPS_PROXY: 'http://proxy.example.test:8080',
      NO_PROXY: 'localhost, *, .corp.example.test',
    })
    expect(res.config).toEqual({ mode: 'direct' })
    expect(res.status.mode).toBe('direct')
    expect(res.status.proxyBypassRules).toBe('*')
  })

  it('prefers lowercase proxy env vars over uppercase and formats Chromium rules', () => {
    const res = resolveNetworkProxyFromEnv({
      HTTP_PROXY: 'http://upper.example.test:8080',
      http_proxy: 'lower.example.test:3128',
      HTTPS_PROXY: 'https://tls-proxy.example.test:8443',
      NO_PROXY: '.corp.example.test 10.0.0.0/8, *.star.example.test',
    })
    expect(res.config).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=lower.example.test:3128;https=https://tls-proxy.example.test:8443',
      proxyBypassRules:
        '<local>,localhost,127.0.0.1,[::1],corp.example.test,.corp.example.test,10.0.0.0/8,*.star.example.test',
    })
    expect(res.status.envSources).toEqual(['NO_PROXY', 'http_proxy', 'HTTPS_PROXY'])
    expect(res.status.warnings).toEqual([])
  })

  it('normalizes socks5h and socks4a via ALL_PROXY fallback', () => {
    const res5 = resolveNetworkProxyFromEnv({ ALL_PROXY: 'socks5h://127.0.0.1:1080' })
    expect(res5.config).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=socks5://127.0.0.1:1080;https=socks5://127.0.0.1:1080',
      proxyBypassRules: '<local>,localhost,127.0.0.1,[::1]',
    })

    const res4 = resolveNetworkProxyFromEnv({ https_proxy: 'socks4a://127.0.0.1:1081' })
    expect(res4.config).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'https=socks4://127.0.0.1:1081',
      proxyBypassRules: '<local>,localhost,127.0.0.1,[::1]',
    })
  })

  it('falls back to system mode and never leaks credentials when proxy URL has user:pass@', () => {
    const res = resolveNetworkProxyFromEnv({
      HTTPS_PROXY: 'http://alice:super-secret-pass@proxy.example.test:8080',
    })
    expect(res.config).toEqual({ mode: 'system' })
    expect(res.status.mode).toBe('system')
    expect(res.status.proxyRules).toBeNull()
    expect(res.status.warnings).toHaveLength(1)
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain('alice')
    expect(serialized).not.toContain('super-secret-pass')
    expect(serialized).not.toContain('proxy.example.test')
  })

  it('rejects unsupported schemes and control characters without leaking raw values', () => {
    const res = resolveNetworkProxyFromEnv({
      HTTP_PROXY: 'ftp://proxy.example.test:21',
      HTTPS_PROXY: 'http://evil.example.test:8080\r\nX-Injected: 1',
    })
    expect(res.config).toEqual({ mode: 'system' })
    expect(res.status.warnings).toHaveLength(2)
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain('X-Injected')
    expect(serialized).not.toContain('evil.example.test')
  })

  it('redacts internal proxy hostnames and bypass rules for shareable diagnostics bundles', () => {
    const fixed = resolveNetworkProxyFromEnv({
      HTTPS_PROXY: 'http://corp-proxy.example.test:3128',
      NO_PROXY: '.staging.example.test,10.0.0.0/8',
    })
    const redactedFixed = redactNetworkStatusForDiagnostics(fixed.status)
    expect(redactedFixed).toEqual({
      mode: 'fixed_servers',
      proxyRules: '[REDACTED]',
      proxyBypassRules: '[REDACTED]',
      envSources: ['NO_PROXY', 'HTTPS_PROXY'],
      warnings: [],
    })
    const serialized = JSON.stringify(redactedFixed)
    expect(serialized).not.toContain('corp-proxy.example.test')
    expect(serialized).not.toContain('staging.example.test')
    expect(serialized).not.toContain('10.0.0.0/8')

    const direct = resolveNetworkProxyFromEnv({ NO_PROXY: '*' })
    expect(redactNetworkStatusForDiagnostics(direct.status).proxyBypassRules).toBe('*')
  })
})
