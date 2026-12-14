import { parsePatchFiles } from '@pierre/diffs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runBoundedGitDiff, truncateUnifiedPatch } from '../electron/git/gitPatchTruncate'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

const repos: TestRepo[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (repos.length > 0) repos.pop()?.cleanup()
})

describe('truncateUnifiedPatch', () => {
  it('truncates a staged new file mid-hunk without parser warnings or exceeding maxBytes', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const raw =
      'diff --git a/big.log b/big.log\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/big.log\n@@ -0,0 +1,200 @@\n' +
      Array.from({ length: 200 }, (_, i) => `+line ${i}`).join('\n') +
      '\n'

    const truncated = truncateUnifiedPatch(raw, 300)
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(300)
    const parsed = parsePatchFiles(truncated)
    expect(parsed[0]?.files[0]?.hunks).toHaveLength(1)
    expect(truncated).toMatch(/@@ -0,0 \+1,\d+ @@/)
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errSpy).not.toHaveBeenCalled()
  })

  it('keeps earlier hunks intact when truncating inside a later hunk', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const raw =
      'diff --git a/a.txt b/a.txt\nindex 111..222 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -10,50 +10,50 @@\n' +
      Array.from({ length: 50 }, (_, i) => `-old ${i}\n+new ${i}`).join('\n') +
      '\n'

    const truncated = truncateUnifiedPatch(raw, 220)
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(220)
    expect(parsePatchFiles(truncated)[0]?.files[0]?.hunks).toHaveLength(2)
    expect(truncated).toContain('@@ -1,3 +1,3 @@')
    expect(truncated).toContain('@@ -10,7 +10,7 @@')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('keeps a bounded prefix within maxBytes when a single overlong line exceeds maxBytes', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const raw =
      'diff --git a/min.js b/min.js\nindex 111..222 100644\n--- a/min.js\n+++ b/min.js\n@@ -1 +1 @@\n-' +
      'a'.repeat(1000) +
      '\n+' +
      'b'.repeat(1000) +
      '\n'

    const truncated = truncateUnifiedPatch(raw, 300)
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(300)
    expect(parsePatchFiles(truncated)[0]?.files[0]?.hunks).toHaveLength(1)
    expect(truncated).toContain('@@ -1,1 +1,0 @@')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('never emits U+FFFD or exceeds maxBytes when slicing mid-UTF-8 emoji', () => {
    const header = 'diff --git a/u.txt b/u.txt\n--- /dev/null\n+++ b/u.txt\n@@ -0,0 +1,1 @@\n'
    const raw = `${header}+${'😀'.repeat(20)}\n`
    const maxBytes = Buffer.byteLength(header, 'utf8') + 11 // + (1) + 2 emojis (8) + partial 2 bytes
    const truncated = truncateUnifiedPatch(raw, maxBytes)

    expect(truncated).not.toContain('\uFFFD')
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(maxBytes)
    expect(parsePatchFiles(truncated)[0]?.files[0]?.hunks).toHaveLength(1)
  })

  it('handles CRLF patches and drops an empty trailing @@ header without synthetic @@ -1,0 +1,0 @@', () => {
    const crlf = [
      'diff --git a/a.txt b/a.txt',
      'index 111..222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,2 +1,50 @@',
      '+one',
      '+two',
      '+three',
      '',
    ].join('\r\n')
    const maxBytes = Buffer.byteLength(crlf, 'utf8') - 5
    const truncatedCrlf = truncateUnifiedPatch(crlf, maxBytes)
    expect(Buffer.byteLength(truncatedCrlf, 'utf8')).toBeLessThanOrEqual(maxBytes)
    expect(parsePatchFiles(truncatedCrlf)[0]?.files[0]?.hunks).toHaveLength(1)

    const headerOnly = 'diff --git a/x.txt b/x.txt\n--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n'
    const cutAtHeader = truncateUnifiedPatch(
      `${headerOnly}+${'x'.repeat(200)}\n`,
      Buffer.byteLength(headerOnly, 'utf8')
    )
    expect(cutAtHeader).not.toContain('@@ -1,0 +1,0 @@')
    expect(Buffer.byteLength(cutAtHeader, 'utf8')).toBeLessThanOrEqual(
      Buffer.byteLength(headerOnly, 'utf8')
    )
  })

  it('truncates deleted diffs cleanly and leaves combined-diff @@@ headers untouched', () => {
    const deleted =
      'diff --git a/del.log b/del.log\ndeleted file mode 100644\nindex 111..000\n--- a/del.log\n+++ /dev/null\n@@ -1,200 +0,0 @@\n' +
      Array.from({ length: 200 }, (_, i) => `-line ${i}`).join('\n') +
      '\n'
    const truncated = truncateUnifiedPatch(deleted, 300)
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(300)
    expect(parsePatchFiles(truncated)[0]?.files[0]?.hunks).toHaveLength(1)
    expect(truncated).toMatch(/@@ -1,\d+ \+0,0 @@/)

    const combined =
      'diff --cc c.txt\nindex 1,2..3\n--- a/c.txt\n+++ b/c.txt\n@@@ -1,2 -1,2 +1,5 @@@\n++ours\n'
    expect(truncateUnifiedPatch(combined, 100)).toContain('@@@ -1,2 -1,2 +1,5 @@@')
  })
})

describe('runBoundedGitDiff', () => {
  it('returns small diffs untruncated, kills & truncates oversize diffs, and rejects non-zero git errors', async () => {
    const repo = await createTestRepo({ 'small.txt': 'a\n', 'big.txt': 'init\n' })
    repos.push(repo)
    repo.write('small.txt', 'b\n')
    repo.write(
      'big.txt',
      `${Array.from({ length: 3000 }, (_, i) => `line ${i} ${'z'.repeat(80)}`).join('\n')}\n`
    )

    const small = await runBoundedGitDiff(repo.cwd, ['diff', '--no-color', '--', 'small.txt'])
    expect(small.truncated).toBe(false)
    expect(small.stdout).toContain('+b')

    const bounded = await runBoundedGitDiff(repo.cwd, ['diff', '--no-color', '--', 'big.txt'], 4096)
    expect(bounded.truncated).toBe(true)
    expect(Buffer.byteLength(bounded.stdout, 'utf8')).toBeLessThanOrEqual(4096)
    expect(parsePatchFiles(bounded.stdout)[0]?.files[0]?.hunks.length).toBeGreaterThan(0)

    await expect(runBoundedGitDiff(repo.cwd, ['diff', '--not-a-valid-git-flag'])).rejects.toThrow()
  }, 20_000)
})
