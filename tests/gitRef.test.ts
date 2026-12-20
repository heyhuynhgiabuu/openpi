import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { getGitCommitDiff, getGitFileDiff } from '../electron/git/gitFileDiff'
import { assertCommitHash } from '../electron/git/gitRef'
import { getGitBranchDiff } from '../electron/git/gitScopedDiffs'
import { createWorktree } from '../electron/git/worktree'
import { gitCommitDiffRequestSchema } from '../src/lib/ipc'
import { GIT_TEST_TIMEOUT_MS, rmDirWithRetry } from './helpers/gitRepo'

const tmpDirs: string[] = []

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

async function makeCommittedRepo(files: Record<string, string>): Promise<string> {
  const dir = makeTmp('openpi-gitref-')
  const git = simpleGit({ baseDir: dir })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test')
  await git.addConfig('commit.gpgsign', 'false')
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  await git.add(Object.keys(files))
  await git.commit('init')
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmDirWithRetry(tmpDirs.pop())
  }
}, GIT_TEST_TIMEOUT_MS)

describe('renderer-controlled refs cannot inject git options', () => {
  it(
    'rejects --output as baseBranch for file and branch diffs without writing a file',
    async () => {
      const dir = await makeCommittedRepo({ 'a.ts': 'a' })
      const sink = makeTmp('openpi-sink-')
      const evil = `--output=${join(sink, 'pwned')}`

      await expect(
        getGitFileDiff(dir, 'a.ts', { scope: 'branch', baseBranch: evil })
      ).rejects.toThrow('Invalid branch name')
      await expect(getGitBranchDiff(dir, evil)).rejects.toThrow('Invalid branch name')

      expect(readdirSync(sink)).toEqual([])
    },
    GIT_TEST_TIMEOUT_MS
  )

  it(
    'rejects non-hex commit hashes at the schema and the git host',
    async () => {
      const dir = await makeCommittedRepo({ 'a.ts': 'a' })
      const sink = makeTmp('openpi-sink-')
      const evil = `--output=${join(sink, 'pwned')}`

      expect(gitCommitDiffRequestSchema.safeParse({ hash: evil }).success).toBe(false)
      expect(gitCommitDiffRequestSchema.safeParse({ hash: 'abc1234' }).success).toBe(true)
      expect(() => assertCommitHash('HEAD')).toThrow('Invalid commit hash')
      await expect(getGitCommitDiff(dir, evil)).rejects.toThrow('Invalid commit hash')

      expect(readdirSync(sink)).toEqual([])
    },
    GIT_TEST_TIMEOUT_MS
  )

  it(
    'rejects option-like worktree base refs before running git',
    async () => {
      const dir = await makeCommittedRepo({ 'a.ts': 'a' })
      const worktreePath = join(makeTmp('openpi-wt-parent-'), 'wt')

      await expect(
        createWorktree({ repoPath: dir, baseBranch: '--detach', worktreePath })
      ).rejects.toThrow('Invalid branch name')
      expect(existsSync(worktreePath)).toBe(false)
    },
    GIT_TEST_TIMEOUT_MS
  )
})

describe('working-tree diff for files the reader declines', () => {
  it(
    'falls back to rawPatch instead of reporting every line removed',
    async () => {
      const dir = await makeCommittedRepo({ 'big.txt': 'a\n'.repeat(260_000) })
      writeFileSync(join(dir, 'big.txt'), `${'a\n'.repeat(260_000)}b\n`)

      const diff = await getGitFileDiff(dir, 'big.txt', { scope: 'unstaged' })

      expect(diff.oldContent).toBeUndefined()
      expect(diff.newContent).toBeUndefined()
      expect(diff.rawPatch).toContain('+b')
      expect(diff.totalAdded).toBe(1)
      expect(diff.totalRemoved).toBe(0)
    },
    GIT_TEST_TIMEOUT_MS
  )

  it(
    'keeps full contents for normal edits and an empty new side for deletions',
    async () => {
      const dir = await makeCommittedRepo({ 'a.ts': 'one\n', 'gone.ts': 'bye\n' })
      writeFileSync(join(dir, 'a.ts'), 'two\n')
      rmSync(join(dir, 'gone.ts'))

      const edited = await getGitFileDiff(dir, 'a.ts', { scope: 'unstaged' })
      expect(edited.oldContent).toBe('one\n')
      expect(edited.newContent).toBe('two\n')

      const deleted = await getGitFileDiff(dir, 'gone.ts', { scope: 'unstaged' })
      expect(deleted.oldContent).toBe('bye\n')
      expect(deleted.newContent).toBe('')
    },
    GIT_TEST_TIMEOUT_MS
  )

  it(
    'shows a labelled preview for oversize untracked files instead of "no changes"',
    async () => {
      const dir = await makeCommittedRepo({ 'a.ts': 'a' })
      writeFileSync(join(dir, 'huge.log'), 'line\n'.repeat(150_000))

      const diff = await getGitFileDiff(dir, 'huge.log', { scope: 'unstaged' })

      expect(diff.isNew).toBe(true)
      expect(diff.totalAdded).toBe(100_000)
      // The label travels as data; the content is only the file's own leading lines.
      expect(diff.truncatedFromBytes).toBe(750_000)
      expect(diff.newContent).toBe('line\n'.repeat(100_000))
    },
    GIT_TEST_TIMEOUT_MS
  )
})
