import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { grepLocalWorkspace } from '../electron/services/workspaceGrep'

let dir = ''

function write(relPath: string, content: string): void {
  const full = path.join(dir, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-grep-'))
  write('a.txt', 'needle one\nneedle two\nneedle three\n')
  write('sub/b.txt', 'plain\n')
  write('digits.txt', 'abc 123 def\nliteral \\d+ here\n')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const fallbackDeps = { listFiles: async () => null }

describe('grepLocalWorkspace', () => {
  it('returns nothing without a cwd, query, or positive time budget', async () => {
    expect(await grepLocalWorkspace(null, 'needle', {}, fallbackDeps)).toEqual([])
    expect(await grepLocalWorkspace(dir, '   ', {}, fallbackDeps)).toEqual([])
    expect(await grepLocalWorkspace(dir, 'needle', { timeBudgetMs: 0 }, fallbackDeps)).toEqual([])
    const hits = await grepLocalWorkspace(dir, 'needle', {}, fallbackDeps)
    expect(hits.map((h) => h.lineNumber)).toEqual([1, 2, 3])
  })

  it('supports plain, regex, invalid regex, and fuzzy (literal) modes', async () => {
    const plain = await grepLocalWorkspace(dir, '\\d+', { mode: 'plain' }, fallbackDeps)
    expect(plain.map((h) => h.lineNumber)).toEqual([2])
    expect(plain[0]?.lineContent).toBe('literal \\d+ here')

    const regex = await grepLocalWorkspace(dir, '\\d+', { mode: 'regex' }, fallbackDeps)
    expect(regex.map((h) => h.lineNumber)).toEqual([1])
    expect(regex[0]?.lineContent).toBe('abc 123 def')
    expect(regex[0]?.matchRanges).toEqual([[4, 6]])

    expect(await grepLocalWorkspace(dir, 'a(b', { mode: 'regex' }, fallbackDeps)).toEqual([])

    const fuzzy = await grepLocalWorkspace(dir, '\\d+', { mode: 'fuzzy' }, fallbackDeps)
    expect(fuzzy).toHaveLength(1)
    expect(fuzzy[0]?.lineContent).toBe('literal \\d+ here')
  })

  it('skips zero-length regex matches and computes inclusive char ranges including unicode/emoji', async () => {
    const zeroLen = await grepLocalWorkspace(dir, '\\d*', { mode: 'regex' }, fallbackDeps)
    expect(zeroLen.map((h) => h.lineContent)).toEqual(['abc 123 def'])
    expect(zeroLen[0]?.matchRanges).toEqual([[4, 6]])

    write('unicode.txt', 'tiếng Việt đẹp 123 end\n😀 123 end\n')
    const uniHits = (await grepLocalWorkspace(dir, '123', { mode: 'plain' }, fallbackDeps)).filter(
      (h) => h.relativePath === 'unicode.txt'
    )
    expect(uniHits).toHaveLength(2)
    expect(uniHits[0]?.matchRanges).toEqual([[15, 17]])
    expect(uniHits[0]?.lineContent.slice(15, 18)).toBe('123')
    expect(uniHits[1]?.matchRanges).toEqual([[3, 5]])
    expect(uniHits[1]?.lineContent.slice(3, 6)).toBe('123')
  })

  it('honours smartCase and maxMatchesPerFile across multiple files', async () => {
    write('mixed.txt', 'Needle capital\n')
    expect(
      await grepLocalWorkspace(dir, 'needle', { mode: 'plain', smartCase: true }, fallbackDeps)
    ).toHaveLength(4)
    expect(
      await grepLocalWorkspace(dir, 'needle', { mode: 'plain', smartCase: false }, fallbackDeps)
    ).toHaveLength(3)
    expect(
      await grepLocalWorkspace(dir, 'Needle', { mode: 'plain', smartCase: true }, fallbackDeps)
    ).toHaveLength(1)
    expect(
      await grepLocalWorkspace(dir, 'NEEDLE', { mode: 'plain', smartCase: true }, fallbackDeps)
    ).toEqual([])

    write('many.txt', Array.from({ length: 8 }, (_, i) => `needle ${i}`).join('\n'))
    const limited = (
      await grepLocalWorkspace(dir, 'needle', { mode: 'plain', maxMatchesPerFile: 2 }, fallbackDeps)
    ).filter((h) => h.relativePath === 'many.txt')
    expect(limited).toHaveLength(2)
  })

  it('skips ignored dirs, dot paths, binaries, >10MB files, and does not follow symlinks', async () => {
    write('node_modules/pkg/ignored.txt', 'needle\n')
    write('.hidden.txt', 'needle\n')
    write('binary.bin', 'needle\0needle\n')
    write('big.txt', `${'x'.repeat(10_000_001)}\nneedle\n`)
    try {
      fs.symlinkSync(path.join(dir, 'a.txt'), path.join(dir, 'link.txt'))
    } catch {
      // Symlink creation may require privileges on Windows; skip assertion there.
    }

    const hits = await grepLocalWorkspace(dir, 'needle', { mode: 'plain' }, fallbackDeps)
    expect(hits.map((h) => h.relativePath)).toEqual(['a.txt', 'a.txt', 'a.txt'])
  })

  it('uses injected pi-env listFiles when available and guards against path traversal', async () => {
    write('deep/nested/c.txt', 'needle\n')
    const listFiles = vi.fn(async () => ['deep/nested/c.txt', '../outside.txt', '.env'])
    const hits = await grepLocalWorkspace(dir, 'needle', { mode: 'plain' }, { listFiles })
    expect(listFiles).toHaveBeenCalledTimes(1)
    expect(hits).toEqual([
      {
        relativePath: 'deep/nested/c.txt',
        fileName: 'c.txt',
        lineNumber: 1,
        lineContent: 'needle',
        matchRanges: [[0, 5]],
      },
    ])
  })

  it('refuses symlinked files pointing outside workspace even when returned by listFiles', async () => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-grep-outside-'))
    try {
      const outsideSecret = path.join(outsideDir, 'secret.txt')
      fs.writeFileSync(outsideSecret, 'outside_needle_secret\n')
      let created = false
      try {
        fs.symlinkSync(outsideSecret, path.join(dir, 'escape-link.txt'))
        created = true
      } catch {
        // Symlink creation may require elevated privileges on Windows.
      }
      if (!created) return
      const hits = await grepLocalWorkspace(
        dir,
        'outside_needle_secret',
        { mode: 'plain' },
        { listFiles: async () => ['escape-link.txt'] }
      )
      expect(hits).toEqual([])
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('keeps regex matchRanges valid and non-negative when a match begins on a newline', async () => {
    write('multiline.txt', 'hello\n  foo bar\n')
    const hits = (await grepLocalWorkspace(dir, '\\s+foo', { mode: 'regex' }, fallbackDeps)).filter(
      (h) => h.relativePath === 'multiline.txt'
    )
    expect(hits).toHaveLength(1)
    expect(hits[0]?.lineNumber).toBe(2)
    expect(hits[0]?.lineContent).toBe('  foo bar')
    const [start, end] = hits[0]?.matchRanges[0] ?? [-1, -1]
    expect(start).toBeGreaterThanOrEqual(0)
    expect(start).toBeLessThanOrEqual(end)
    expect(end).toBeLessThan(hits[0]?.lineContent.length ?? 0)
    expect(hits[0]?.lineContent.slice(start, end + 1)).toBe('  foo')
  })

  it('bounds catastrophic regex backtracking within timeBudgetMs without freezing', async () => {
    write('redos.txt', `${'a'.repeat(45)}!\n`)
    const started = Date.now()
    const hits = await grepLocalWorkspace(
      dir,
      '(a+)+$',
      { mode: 'regex', timeBudgetMs: 150 },
      { listFiles: async () => ['redos.txt'] }
    )
    const elapsedMs = Date.now() - started
    expect(hits).toEqual([])
    expect(elapsedMs).toBeLessThan(1_000)
  })

  it('stops scanning once maxMatchesPerFile is reached before a catastrophic tail', async () => {
    write('early-hit.txt', `foo\n${'a'.repeat(45)}!\n`)
    const hits = await grepLocalWorkspace(
      dir,
      'foo|(a+)+$',
      { mode: 'regex', maxMatchesPerFile: 1, timeBudgetMs: 150 },
      { listFiles: async () => ['early-hit.txt'] }
    )
    expect(hits).toHaveLength(1)
    expect(hits[0]?.lineContent).toBe('foo')
  })

  it('caps file listing timeout to a fraction of timeBudgetMs so matching retains budget', async () => {
    const listFiles = vi.fn(async (_cwd: string, _timeoutMs: number) => null)
    const hits = await grepLocalWorkspace(dir, 'needle', { timeBudgetMs: 400 }, { listFiles })
    expect(listFiles).toHaveBeenCalledWith(path.resolve(dir), 100)
    expect(hits.map((h) => h.lineNumber)).toEqual([1, 2, 3])
  })
})
