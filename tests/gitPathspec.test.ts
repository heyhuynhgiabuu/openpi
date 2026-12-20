import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { checkoutBranch } from '../electron/git/gitHost'
import { assertSafeGitPathspec, readWorkingText } from '../electron/git/gitInternal'
import { assertSafeBranchName } from '../electron/git/gitRef'
import { createBranch, discardFile, stageFile } from '../electron/git/gitMutations'
import { GIT_TEST_TIMEOUT_MS, rmDirWithRetry } from './helpers/gitRepo'

const tmpDirs: string[] = []

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

async function makeRepo(): Promise<string> {
  const dir = makeTmp('openpi-pathspec-')
  const git = simpleGit({ baseDir: dir })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test')
  await git.addConfig('commit.gpgsign', 'false')
  return dir
}

async function stagedFiles(dir: string): Promise<string[]> {
  return (await simpleGit({ baseDir: dir }).status()).staged.sort()
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmDirWithRetry(tmpDirs.pop())
  }
}, GIT_TEST_TIMEOUT_MS)

describe('assertSafeGitPathspec', () => {
  it('rejects empty, absolute, dot, and traversal paths', () => {
    for (const bad of ['', '.', './a', 'a/../b', '../secret', '/etc/passwd', 'a\0b', 'a//b']) {
      expect(() => assertSafeGitPathspec(bad), bad).toThrow('Invalid git file path')
    }
  })

  it('accepts normal repo-relative paths, including a leading dash', () => {
    expect(assertSafeGitPathspec('src/app.ts')).toBe('src/app.ts')
    expect(assertSafeGitPathspec('-notes.md')).toBe('-notes.md')
  })
})

describe('assertSafeBranchName', () => {
  it('rejects option-like and malformed ref names', () => {
    for (const bad of [
      '',
      '-f',
      '--orphan',
      'a..b',
      'a b',
      'x.lock',
      'feat/',
      '/x',
      'a@{1}',
      'a:b',
      'a\u0001b',
      'a\u007fb',
    ]) {
      expect(() => assertSafeBranchName(bad), bad).toThrow('Invalid branch name')
    }
  })

  it('accepts ordinary branch names', () => {
    expect(assertSafeBranchName('feat/ok-1')).toBe('feat/ok-1')
  })
})

describe('git mutations treat paths literally', () => {
  // Windows forbids `*` in file names; the deletion-path test below covers globs there.
  it.skipIf(process.platform === 'win32')(
    'stages only a file literally named `*`, not every file',
    async () => {
      const dir = await makeRepo()
      writeFileSync(join(dir, '.env'), 'SECRET=1')
      writeFileSync(join(dir, 'x.ts'), 'x')
      writeFileSync(join(dir, '*'), 'star')

      await stageFile(dir, '*')

      expect(await stagedFiles(dir)).toEqual(['*'])
    }
  )

  it('does not untrack the whole index when a missing `*` takes the deletion path', async () => {
    const dir = await makeRepo()
    const git = simpleGit({ baseDir: dir })
    writeFileSync(join(dir, 'a.ts'), 'a')
    writeFileSync(join(dir, 'b.ts'), 'b')
    await git.add(['a.ts', 'b.ts'])
    await git.commit('init')

    await stageFile(dir, '*')

    expect(await stagedFiles(dir)).toEqual([])
  })

  it('stages files whose names look like options or globs', async () => {
    const dir = await makeRepo()
    mkdirSync(join(dir, 'app'))
    writeFileSync(join(dir, '-notes.md'), 'n')
    writeFileSync(join(dir, 'app', '[id].tsx'), 'p')
    writeFileSync(join(dir, 'app', 'other.tsx'), 'o')

    await stageFile(dir, '-notes.md')
    await stageFile(dir, 'app/[id].tsx')

    expect(await stagedFiles(dir)).toEqual(['-notes.md', 'app/[id].tsx'])
  })

  it('discards only the named file', async () => {
    const dir = await makeRepo()
    const git = simpleGit({ baseDir: dir })
    writeFileSync(join(dir, 'a.ts'), 'a')
    writeFileSync(join(dir, 'b.ts'), 'b')
    await git.add(['a.ts', 'b.ts'])
    await git.commit('init')
    writeFileSync(join(dir, 'a.ts'), 'a2')
    writeFileSync(join(dir, 'b.ts'), 'b2')

    await expect(discardFile(dir, '*.ts')).rejects.toThrow()
    await discardFile(dir, 'a.ts')

    const modified = (await git.status()).modified
    expect(modified).toEqual(['b.ts'])
  })

  it('rejects option-like branch names before invoking git', async () => {
    const dir = await makeRepo()
    await expect(createBranch(dir, '-D')).rejects.toThrow('Invalid branch name')
    await expect(checkoutBranch(dir, '-f')).rejects.toThrow('Invalid branch name')
  })
})

describe('readWorkingText', () => {
  it('reads regular files inside the worktree', () => {
    const dir = makeTmp('openpi-wt-')
    writeFileSync(join(dir, 'real.txt'), 'hello')
    expect(readWorkingText(dir, 'real.txt')).toBe('hello')
  })

  it('returns the symlink target string (git blob form) instead of following it', () => {
    const dir = makeTmp('openpi-wt-')
    const outside = makeTmp('openpi-out-')
    const secret = join(outside, 'secret.txt')
    writeFileSync(secret, 'TOP SECRET')
    symlinkSync(secret, join(dir, 'link.txt'))

    expect(readWorkingText(dir, 'link.txt')).toBe(secret)
  })

  it('refuses paths that escape through a symlinked directory', () => {
    const dir = makeTmp('openpi-wt-')
    const outside = makeTmp('openpi-out-')
    writeFileSync(join(outside, 'secret.txt'), 'TOP SECRET')
    symlinkSync(outside, join(dir, 'escape'))

    expect(readWorkingText(dir, 'escape/secret.txt')).toBeNull()
  })

  it('skips files above the diff size cap', () => {
    const dir = makeTmp('openpi-wt-')
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(500_001))
    expect(readWorkingText(dir, 'big.txt')).toBeNull()
  })
})
