import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  defaultDataDir,
  getAgentDir,
  isPathInside,
  releaseChannelFor,
  resolveHeadlessHostConfig,
} from '../daemon/hostConfig'

describe('daemon/hostConfig', () => {
  it('computes platform defaultDataDir and honors OPENPI_DATA_DIR override', () => {
    expect(defaultDataDir({ platform: 'darwin', env: {}, homeDir: '/Users/dev' })).toBe(
      path.posix.join('/Users/dev', 'Library', 'Application Support', 'OpenPi')
    )
    expect(
      defaultDataDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/xdg' }, homeDir: '/home/dev' })
    ).toBe(path.posix.join('/xdg', 'OpenPi'))
    expect(
      defaultDataDir({
        platform: 'linux',
        env: { XDG_CONFIG_HOME: 'relative/path' },
        homeDir: '/home/dev',
      })
    ).toBe(path.posix.join('/home/dev', '.config', 'OpenPi'))
    expect(
      defaultDataDir({
        platform: 'win32',
        env: { APPDATA: 'C:\\AppData' },
        homeDir: 'C:\\Users\\a',
      })
    ).toBe(path.win32.join('C:\\AppData', 'OpenPi'))

    const cfg = resolveHeadlessHostConfig({
      env: { OPENPI_DATA_DIR: '/custom/openpi', HOME: '/home/sandbox' },
      platform: 'linux',
      version: '0.12.0-beta.1',
    })
    expect(cfg.dataDir).toBe(path.resolve('/custom/openpi'))
    expect(cfg.agentDir).toBe(path.join('/home/sandbox', '.pi', 'agent'))
    expect(cfg.version).toBe('0.12.0-beta.1')
    expect(cfg.isPackaged).toBe(false)
    expect(getAgentDir({ HOME: '/tmp/home' })).toBe(path.join('/tmp/home', '.pi', 'agent'))
    expect(releaseChannelFor('0.12.0-alpha.3', {})).toBe('alpha')
  })

  it('preserves isPathInside boundary semantics including ..drafts', () => {
    expect(isPathInside('/repo', '/repo', path.posix)).toBe(true)
    expect(isPathInside('/repo', '/repo/..drafts', path.posix)).toBe(true)
    expect(isPathInside('/repo', '/repo/../other', path.posix)).toBe(false)
    expect(isPathInside('/repo', '/other', path.posix)).toBe(false)
  })
})
