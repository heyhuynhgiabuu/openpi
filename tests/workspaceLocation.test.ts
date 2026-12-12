import { describe, expect, it } from 'vitest'
import {
  displayNameForWorkspaceLocation,
  localBasename,
  formatRemoteWorkspaceKey,
  isRemoteWorkspaceKey,
  parseWorkspaceLocation,
  remoteBasename,
} from '../src/lib/workspaceLocation'

describe('workspaceLocation', () => {
  it('round-trips remote workspace keys with special characters', () => {
    const key = formatRemoteWorkspaceKey('dev box/1', '/home/alice/my repo+v2')
    expect(isRemoteWorkspaceKey(key)).toBe(true)
    const parsed = parseWorkspaceLocation(key)
    expect(parsed).toEqual({
      kind: 'remote',
      key,
      targetId: 'dev box/1',
      remoteCwd: '/home/alice/my repo+v2',
    })
  })

  it('preserves remoteCwd paths and root cleanly', () => {
    expect(parseWorkspaceLocation(formatRemoteWorkspaceKey('t1', '/srv/app'))).toMatchObject({
      kind: 'remote',
      targetId: 't1',
      remoteCwd: '/srv/app',
    })
    expect(parseWorkspaceLocation(formatRemoteWorkspaceKey('t1', '/'))).toMatchObject({
      kind: 'remote',
      targetId: 't1',
      remoteCwd: '/',
    })
  })

  it('treats local paths cleanly and rejects malformed ssh keys', () => {
    expect(isRemoteWorkspaceKey('/Users/dev/openpi')).toBe(false)
    expect(parseWorkspaceLocation('/Users/dev/openpi')).toEqual({
      kind: 'local',
      path: '/Users/dev/openpi',
    })
    expect(() => parseWorkspaceLocation('ssh://missing-slash')).toThrow(
      /Invalid remote workspace key/
    )
  })

  it('formats display names and basenames for remote locations', () => {
    const key = formatRemoteWorkspaceKey('prod', '/var/www/openpi')
    expect(remoteBasename('/var/www/openpi')).toBe('openpi')
    expect(remoteBasename('/')).toBe('/')
    expect(displayNameForWorkspaceLocation(key)).toBe('openpi')
    expect(displayNameForWorkspaceLocation(key, 'prod-box')).toBe('prod-box:openpi')
  })
})

describe('localBasename', () => {
  it.each([
    ['/Users/dev/proj', 'proj'],
    ['/Users/dev/proj/', 'proj'],
    ['/Users/dev/foo\\bar', 'foo\\bar'],
    ['C:\\Users\\dev\\proj', 'proj'],
    ['c:/Users/dev/proj', 'proj'],
    ['\\\\server\\share\\proj\\', 'proj'],
    ['/', '/'],
  ])('%s -> %s', (input, name) => {
    expect(localBasename(input)).toBe(name)
  })
})
