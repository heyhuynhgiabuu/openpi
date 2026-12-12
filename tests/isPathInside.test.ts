import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isPathInside } from '../electron/services/shellEnv'

describe('isPathInside', () => {
  it.each([
    ['/ws', '/ws', true],
    ['/ws', '/ws/a.txt', true],
    ['/ws', '/ws/sub/a.txt', true],
    ['/ws', '/ws/..drafts', true],
    ['/ws', '/ws/..drafts/a.md', true],
    ['/ws', '/ws/a..b', true],
    ['/ws', '/ws/sub/../a.txt', true],
    ['/ws', '/', false],
    ['/ws', '/ws/..', false],
    ['/ws', '/ws/../x', false],
    ['/ws', '/ws-other/a.txt', false],
    ['/ws', '/wsx', false],
    ['/ws', '/elsewhere/ws/a.txt', false],
    ['/ws/', '/ws/a.txt', true],
  ])('posix: %s contains %s → %s', (parent, child, expected) => {
    expect(isPathInside(parent, child, path.posix)).toBe(expected)
  })

  it.each([
    ['C:\\ws', 'C:\\ws', true],
    ['C:\\ws', 'C:\\ws\\a.txt', true],
    ['C:\\ws', 'C:\\ws\\..drafts\\a.md', true],
    ['C:\\ws', 'C:/ws/sub/a.txt', true],
    ['C:\\ws', 'c:\\WS\\a.txt', true],
    ['C:\\ws', 'C:\\ws\\..', false],
    ['C:\\ws', 'C:\\ws\\..\\x', false],
    ['C:\\ws', 'C:\\ws-other\\a.txt', false],
    ['C:\\ws', 'D:\\ws\\a.txt', false],
  ])('win32: %s contains %s → %s', (parent, child, expected) => {
    expect(isPathInside(parent, child, path.win32)).toBe(expected)
  })
})
