import { describe, expect, it, vi } from 'vitest'
import { resolveNetworkProxyFromEnv } from '../electron/services/networkProxyRules'
import { enrichEnvFromLoginShell, parseLoginShellEnvOutput } from '../electron/services/shellEnv'

describe('shellEnv login-shell enrichment', () => {
  it('parses only allowlisted keys between sentinels, ignoring MOTD noise and secrets', () => {
    const stdout = [
      'Welcome to zsh!',
      '__OPENPI_ENV_START__',
      'PATH=/opt/homebrew/bin:/usr/bin',
      'HTTPS_PROXY=http://proxy.example.test:8080',
      'no_proxy=localhost,.corp.example.test',
      'NODE_EXTRA_CA_CERTS=/etc/ssl/corp-ca.pem',
      'OPENAI_API_KEY=sk-should-not-be-harvested',
      'AWS_SECRET_ACCESS_KEY=secret-should-not-be-harvested',
      'HTTP_PROXY=http://bad\0value',
      '__OPENPI_ENV_END__',
      'Trailing line',
    ].join('\n')

    expect(parseLoginShellEnvOutput(stdout)).toEqual({
      PATH: '/opt/homebrew/bin:/usr/bin',
      HTTPS_PROXY: 'http://proxy.example.test:8080',
      no_proxy: 'localhost,.corp.example.test',
      NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem',
    })
  })

  it('returns empty object when sentinel markers are missing', () => {
    expect(parseLoginShellEnvOutput('PATH=/usr/bin\nHTTPS_PROXY=http://p:8080\n')).toEqual({})
  })

  it('merges PATH, fills missing proxy/CA vars, and preserves existing launch env', () => {
    const env: NodeJS.ProcessEnv = {
      SHELL: '/bin/zsh',
      HOME: '/Users/tester',
      PATH: '/usr/bin:/bin',
      HTTP_PROXY: 'http://explicit-launch.example.test:3128',
    }
    const spawnMock = vi.fn(() => ({
      status: 0,
      stdout: [
        '__OPENPI_ENV_START__',
        'PATH=/opt/homebrew/bin:/usr/bin',
        'HTTP_PROXY=http://shell-profile.example.test:8080',
        'HTTPS_PROXY=http://shell-https.example.test:8443',
        'NO_PROXY=localhost,127.0.0.1',
        'NODE_EXTRA_CA_CERTS=/Users/tester/corp-ca.pem',
        '__OPENPI_ENV_END__',
      ].join('\n'),
    }))

    enrichEnvFromLoginShell({
      env,
      platform: 'darwin',
      // SAFETY: test stub only implements the `status` and `stdout` fields inspected by `enrichEnvFromLoginShell`.
      spawn: spawnMock as unknown as typeof import('node:child_process').spawnSync,
    })

    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin')
    expect(env.HTTP_PROXY).toBe('http://explicit-launch.example.test:3128')
    expect(env.HTTPS_PROXY).toBe('http://shell-https.example.test:8443')
    expect(env.NO_PROXY).toBe('localhost,127.0.0.1')
    expect(env.NODE_EXTRA_CA_CERTS).toBe('/Users/tester/corp-ca.pem')
  })

  it('does not let login-shell lowercase proxy var override explicit uppercase launch proxy', () => {
    const env: NodeJS.ProcessEnv = {
      SHELL: '/bin/zsh',
      HOME: '/Users/tester',
      HTTPS_PROXY: 'http://chosen.example.test:8080',
    }
    const spawnMock = vi.fn(() => ({
      status: 0,
      stdout: [
        '__OPENPI_ENV_START__',
        'https_proxy=http://profile.example.test:3128',
        '__OPENPI_ENV_END__',
      ].join('\n'),
    }))

    enrichEnvFromLoginShell({
      env,
      platform: 'darwin',
      // SAFETY: test stub only implements `status` and `stdout` read by `enrichEnvFromLoginShell`.
      spawn: spawnMock as unknown as typeof import('node:child_process').spawnSync,
    })

    expect(env.https_proxy).toBeUndefined()
    expect(resolveNetworkProxyFromEnv(env).config).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'https=chosen.example.test:8080',
      proxyBypassRules: '<local>,localhost,127.0.0.1,[::1]',
    })
  })

  it('no-ops on win32', () => {
    const spawnMock = vi.fn()
    enrichEnvFromLoginShell({
      env: { SHELL: '/bin/zsh' },
      platform: 'win32',
      spawn: spawnMock as unknown as typeof import('node:child_process').spawnSync,
    })
    expect(spawnMock).not.toHaveBeenCalled()
  })
})
