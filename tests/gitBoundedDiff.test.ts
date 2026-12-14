import fs from 'node:fs'
import path from 'node:path'
import { parsePatchFiles } from '@pierre/diffs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitFileDiff } from '../electron/git/gitDiffStatus'
import { MAX_DIFF_PREVIEW_BYTES } from '../electron/git/gitPatchTruncate'
import { getGitBranchDiff, getGitStagedDiff } from '../electron/git/gitScopedDiffs'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

describe('bounded local oversize diffs (integration)', () => {
  let repo: TestRepo

  beforeEach(async () => {
    repo = await createTestRepo({ 'src/app.ts': 'export const ok = true\n' })
  })

  afterEach(() => {
    repo?.cleanup()
  })

  it('bounds oversize staged new files and getGitStagedDiff with truncatedFromBytes', async () => {
    const big =
      Array.from({ length: 6_000 }, (_, i) => `line ${i} ${'x'.repeat(90)}`).join('\n') + '\n'
    const bigBytes = Buffer.byteLength(big, 'utf8')
    repo.write('src/staged-big.txt', big)
    await repo.git.add('src/staged-big.txt')

    for (const scope of ['staged', 'auto'] as const) {
      const diff = await getGitFileDiff(repo.cwd, 'src/staged-big.txt', { scope })
      expect(diff.rawPatch.length).toBeGreaterThan(0)
      expect(Buffer.byteLength(diff.rawPatch, 'utf8')).toBeLessThanOrEqual(MAX_DIFF_PREVIEW_BYTES)
      expect(parsePatchFiles(diff.rawPatch)[0]?.files[0]?.hunks.length).toBeGreaterThan(0)
      expect(diff.oldContent).toBeUndefined()
      expect(diff.newContent).toBeUndefined()
      expect(diff.truncatedFromBytes).toBe(bigBytes)
    }

    const stagedMap = await getGitStagedDiff(repo.cwd)
    const entry = stagedMap?.['src/staged-big.txt']
    expect(entry?.truncatedFromBytes).toBe(bigBytes)
    expect(Buffer.byteLength(entry?.rawPatch ?? '', 'utf8')).toBeLessThanOrEqual(
      MAX_DIFF_PREVIEW_BYTES
    )
  }, 20_000)

  it('keeps small edits on oversize staged files readable without truncation', async () => {
    const big =
      Array.from({ length: 6_000 }, (_, i) => `line ${i} ${'x'.repeat(90)}`).join('\n') + '\n'
    repo.write('src/staged-edit.txt', big)
    await repo.stage()
    await repo.commit('add large file')

    repo.write('src/staged-edit.txt', `${big}tail line\n`)
    await repo.git.add('src/staged-edit.txt')

    const diff = await getGitFileDiff(repo.cwd, 'src/staged-edit.txt', { scope: 'staged' })
    expect(diff.rawPatch).toContain('+tail line')
    expect(diff.oldContent).toBeUndefined()
    expect(diff.newContent).toBeUndefined()
    expect(diff.truncatedFromBytes).toBeUndefined()
  }, 20_000)

  it('bounds oversize unstaged rewrites with valid truncated rawPatch', async () => {
    const original =
      Array.from({ length: 6_000 }, (_, i) => `old ${i} ${'a'.repeat(90)}`).join('\n') + '\n'
    const rewritten =
      Array.from({ length: 6_000 }, (_, i) => `new ${i} ${'b'.repeat(90)}`).join('\n') + '\n'
    const rewrittenBytes = Buffer.byteLength(rewritten, 'utf8')
    repo.write('src/unstaged-big.txt', original)
    await repo.stage()
    await repo.commit('add original')

    repo.write('src/unstaged-big.txt', rewritten)

    const diff = await getGitFileDiff(repo.cwd, 'src/unstaged-big.txt', { scope: 'unstaged' })
    expect(diff.rawPatch.length).toBeGreaterThan(0)
    expect(Buffer.byteLength(diff.rawPatch, 'utf8')).toBeLessThanOrEqual(MAX_DIFF_PREVIEW_BYTES)
    expect(parsePatchFiles(diff.rawPatch)[0]?.files[0]?.hunks.length).toBeGreaterThan(0)
    expect(diff.oldContent).toBeUndefined()
    expect(diff.newContent).toBeUndefined()
    expect(diff.truncatedFromBytes).toBeGreaterThanOrEqual(rewrittenBytes)
  }, 20_000)

  it('reports actual file size rather than inflating to the 500 KB cap when a 300 KB rewrite produces an oversize patch', async () => {
    const original =
      Array.from({ length: 3_000 }, (_, i) => `old ${i} ${'a'.repeat(90)}`).join('\n') + '\n'
    const rewritten =
      Array.from({ length: 3_000 }, (_, i) => `new ${i} ${'b'.repeat(90)}`).join('\n') + '\n'
    const fileBytes = Buffer.byteLength(rewritten, 'utf8')
    expect(fileBytes).toBeLessThan(MAX_DIFF_PREVIEW_BYTES)

    repo.write('src/medium-rewrite.txt', original)
    await repo.stage()
    await repo.commit('add 300 KB file')
    repo.write('src/medium-rewrite.txt', rewritten)

    const diff = await getGitFileDiff(repo.cwd, 'src/medium-rewrite.txt', { scope: 'unstaged' })
    expect(Buffer.byteLength(diff.rawPatch, 'utf8')).toBeLessThanOrEqual(MAX_DIFF_PREVIEW_BYTES)
    expect(diff.truncatedFromBytes).toBe(fileBytes)
  }, 20_000)

  it('handles small edits and oversize rewrites/renames on branch diffs safely', async () => {
    const original =
      Array.from({ length: 6_000 }, (_, i) => `base ${i} ${'a'.repeat(90)}`).join('\n') + '\n'
    const rewritten =
      Array.from({ length: 6_000 }, (_, i) => `head ${i} ${'b'.repeat(90)}`).join('\n') + '\n'
    const shared =
      Array.from({ length: 7_500 }, (_, i) => `keep ${i} ${'k'.repeat(85)}`).join('\n') + '\n'
    const dropped =
      Array.from({ length: 6_000 }, (_, i) => `drop ${i} ${'d'.repeat(85)}`).join('\n') + '\n'
    const renameOld = `${shared}${dropped}`
    repo.write('src/branch-small.txt', original)
    repo.write('src/branch-big.txt', original)
    repo.write('src/rename-old.txt', renameOld)
    await repo.stage()
    await repo.commit('add branch fixtures')

    await repo.git.checkoutLocalBranch('feat/big-diff')
    repo.write('src/branch-small.txt', `${original}small branch edit\n`)
    repo.write('src/branch-big.txt', rewritten)
    fs.rmSync(path.join(repo.cwd, 'src/rename-old.txt'))
    repo.write('src/rename-new.txt', shared)
    await repo.stage()
    await repo.commit('branch changes')

    const smallDiff = await getGitFileDiff(repo.cwd, 'src/branch-small.txt', {
      scope: 'branch',
      baseBranch: 'main',
    })
    expect(smallDiff.rawPatch).toContain('+small branch edit')
    expect(smallDiff.oldContent).toBeUndefined()
    expect(smallDiff.newContent).toBeUndefined()
    expect(smallDiff.truncatedFromBytes).toBeUndefined()

    const bigDiff = await getGitFileDiff(repo.cwd, 'src/branch-big.txt', {
      scope: 'branch',
      baseBranch: 'main',
    })
    expect(bigDiff.rawPatch.length).toBeGreaterThan(0)
    expect(Buffer.byteLength(bigDiff.rawPatch, 'utf8')).toBeLessThanOrEqual(MAX_DIFF_PREVIEW_BYTES)
    expect(parsePatchFiles(bigDiff.rawPatch)[0]?.files[0]?.hunks.length).toBeGreaterThan(0)
    expect(bigDiff.oldContent).toBeUndefined()
    expect(bigDiff.newContent).toBeUndefined()
    expect(bigDiff.truncatedFromBytes).toBeGreaterThanOrEqual(Buffer.byteLength(rewritten, 'utf8'))

    const branchMap = await getGitBranchDiff(repo.cwd, 'main')
    const renamed = branchMap?.['src/rename-new.txt']
    expect(renamed?.truncatedFromBytes).toBe(Buffer.byteLength(renameOld, 'utf8'))
    expect(Buffer.byteLength(renamed?.rawPatch ?? '', 'utf8')).toBeLessThanOrEqual(
      MAX_DIFF_PREVIEW_BYTES
    )
  }, 20_000)
})
