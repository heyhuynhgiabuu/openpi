import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  defaultDataDir,
  getAgentDir,
  isPathInside,
  knownProtectedDataRoots,
  legacyDefaultDataDir,
  releaseChannelFor,
  resolveHeadlessHostConfig,
} from '../daemon/hostConfig'

describe('daemon/hostConfig', () => {
  it('computes platform defaultDataDir, legacyDefaultDataDir, and COCA_DATA_DIR/OPENPI_DATA_DIR precedence', () => {
    expect(defaultDataDir({ platform: 'darwin', env: {}, homeDir: '/Users/dev' })).toBe(
      path.posix.join('/Users/dev', '.coca')
    )
    expect(
      defaultDataDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/xdg' }, homeDir: '/home/dev' })
    ).toBe(path.posix.join('/home/dev', '.coca'))
    expect(
      defaultDataDir({
        platform: 'win32',
        env: { APPDATA: 'C:\\AppData' },
        homeDir: 'C:\\Users\\a',
      })
    ).toBe(path.win32.join('C:\\AppData', 'Coca'))

    expect(legacyDefaultDataDir({ platform: 'darwin', env: {}, homeDir: '/Users/dev' })).toBe(
      path.posix.join('/Users/dev', 'Library', 'Application Support', 'OpenPi')
    )
    expect(
      legacyDefaultDataDir({
        platform: 'linux',
        env: { XDG_CONFIG_HOME: '/xdg' },
        homeDir: '/home/dev',
      })
    ).toBe(path.posix.join('/xdg', 'OpenPi'))
    expect(
      legacyDefaultDataDir({
        platform: 'linux',
        env: { XDG_CONFIG_HOME: 'relative/path' },
        homeDir: '/home/dev',
      })
    ).toBe(path.posix.join('/home/dev', '.config', 'OpenPi'))
    expect(
      legacyDefaultDataDir({
        platform: 'win32',
        env: { APPDATA: 'C:\\AppData' },
        homeDir: 'C:\\Users\\a',
      })
    ).toBe(path.win32.join('C:\\AppData', 'OpenPi'))

    const roots = knownProtectedDataRoots('/custom/active', {
      platform: 'darwin',
      env: {},
      homeDir: '/Users/dev',
    })
    expect(roots).toEqual([
      '/custom/active',
      '/Users/dev/.coca',
      '/Users/dev/.openpi-daemon',
      '/Users/dev/Library/Application Support/OpenPi',
    ])

    const cfgCoca = resolveHeadlessHostConfig({
      env: {
        COCA_DATA_DIR: '/custom/coca',
        OPENPI_DATA_DIR: '/custom/openpi',
        HOME: '/home/sandbox',
      },
      platform: 'linux',
      version: '0.12.0-beta.1',
    })
    expect(cfgCoca.dataDir).toBe(path.resolve('/custom/coca'))

    const cfgLegacy = resolveHeadlessHostConfig({
      env: { OPENPI_DATA_DIR: '/custom/openpi', HOME: '/home/sandbox' },
      platform: 'linux',
      version: '0.12.0-beta.1',
    })
    expect(cfgLegacy.dataDir).toBe(path.posix.join('/home/sandbox', '.coca'))
    expect(cfgLegacy.agentDir).toBe(path.join('/home/sandbox', '.pi', 'agent'))
    expect(cfgLegacy.version).toBe('0.12.0-beta.1')
    expect(cfgLegacy.isPackaged).toBe(false)
    expect(getAgentDir({ HOME: '/tmp/home' })).toBe(path.join('/tmp/home', '.pi', 'agent'))
    expect(releaseChannelFor('0.12.0-alpha.3', {})).toBe('alpha')
    expect(
      releaseChannelFor('0.12.0', { COCA_RELEASE_CHANNEL: 'rc', OPENPI_RELEASE_CHANNEL: 'beta' })
    ).toBe('rc')
    expect(releaseChannelFor('0.12.0', { OPENPI_RELEASE_CHANNEL: 'rc' })).toBe('beta')
  })

  it('preserves isPathInside boundary semantics including ..drafts', () => {
    expect(isPathInside('/repo', '/repo', path.posix)).toBe(true)
    expect(isPathInside('/repo', '/repo/..drafts', path.posix)).toBe(true)
    expect(isPathInside('/repo', '/repo/../other', path.posix)).toBe(false)
    expect(isPathInside('/repo', '/other', path.posix)).toBe(false)
  })
})
