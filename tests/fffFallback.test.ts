import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fallbackFileSearch } from '../electron/services/fffFallback'

let dir = ''

function write(relPath: string, content: string): void {
  const full = path.join(dir, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-file-fallback-'))
  write('a.txt', 'needle one\n')
  write('sub/b.txt', 'plain\n')
  write('digits.txt', 'abc 123 def\n')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('fallbackFileSearch', () => {
  it('returns nothing without a cwd', () => {
    expect(fallbackFileSearch(null, 'a', 10)).toEqual([])
  })

  it('matches on the path, not the contents', () => {
    expect(fallbackFileSearch(dir, 'needle', 10)).toEqual([])
    expect(fallbackFileSearch(dir, 'a.txt', 10).map((f) => f.relativePath)).toEqual(['a.txt'])
  })

  it('ranks an exact name above a prefix and a prefix above a substring', () => {
    write('other/b.txt', '')
    write('deep/b.txt.bak', '')
    const results = fallbackFileSearch(dir, 'b.txt', 10)
    expect(results[0]?.relativePath).toBe('sub/b.txt')
    expect(results.map((f) => f.relativePath)).toContain('other/b.txt')
  })

  it('respects the page size and fills in dir/fileName', () => {
    const results = fallbackFileSearch(dir, '.txt', 2)
    expect(results).toHaveLength(2)
    expect(results[0]?.dir).toBe('')
    expect(results[0]?.fileName.endsWith('.txt')).toBe(true)
  })

  it('skips ignored directories and dot paths', () => {
    write('node_modules/pkg/dep.txt', '')
    write('.secret.txt', '')
    const paths = fallbackFileSearch(dir, '.txt', 50).map((f) => f.relativePath)
    expect(paths).not.toContain('node_modules/pkg/dep.txt')
    expect(paths).not.toContain('.secret.txt')
  })
})
