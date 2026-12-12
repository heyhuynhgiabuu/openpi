import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { withRenameSources } from '../electron/git/gitCommitScope'
import { commitFiles } from '../electron/git/gitMutations'

// Pin identity: env vars beat .git/config, so a CI runner's empty identity cannot break commits.
process.env.GIT_AUTHOR_NAME = 'OpenPi Test'
process.env.GIT_AUTHOR_EMAIL = 'openpi@example.com'
process.env.GIT_COMMITTER_NAME = 'OpenPi Test'
process.env.GIT_COMMITTER_EMAIL = 'openpi@example.com'

// Real git repositories are slow on Windows CI.
const GIT_TEST_TIMEOUT_MS = 60_000
let tmp: string | null = null

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** A repo with one commit holding `README.md` and `old.txt`. */
function makeRepo(): string {
  tmp = mkdtempSync(join(tmpdir(), 'openpi-commit-only-'))
  git(tmp, ['init', '-b', 'main'])
  writeFileSync(join(tmp, 'README.md'), 'initial\n')
  writeFileSync(join(tmp, 'old.txt'), 'old\n')
  git(tmp, ['add', '--', 'README.md', 'old.txt'])
  git(tmp, ['commit', '-m', 'initial'])
  return tmp
}

const committedPaths = (repo: string) =>
  git(repo, ['show', '--name-only', '--no-renames', '--format=', 'HEAD'])
    .split('\n')
    .filter(Boolean)
    .sort()
const stagedPaths = (repo: string) =>
  git(repo, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean).sort()
const commitCount = (repo: string) => git(repo, ['rev-list', '--count', 'HEAD']).trim()

afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  tmp = null
})

describe('commitFiles commits only the selected paths', () => {
  const itGit = (name: string, fn: () => Promise<void>) => it(name, fn, GIT_TEST_TIMEOUT_MS)

  itGit('leaves a path staged outside the selection staged and out of the commit', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'feature.txt'), 'feature\n')
    writeFileSync(join(repo, 'secret.env'), 'TOKEN=x\n')
    git(repo, ['add', '--', 'secret.env'])

    await commitFiles(repo, ['feature.txt'], 'add feature')

    expect(committedPaths(repo)).toEqual(['feature.txt'])
    expect(stagedPaths(repo)).toEqual(['secret.env'])
  })

  itGit('commits a deleted file whether or not the deletion was already staged', async () => {
    const repo = makeRepo()
    unlinkSync(join(repo, 'old.txt'))
    git(repo, ['rm', '--cached', '--', 'README.md'])
    unlinkSync(join(repo, 'README.md'))

    await commitFiles(repo, ['old.txt', 'README.md'], 'remove both')

    expect(committedPaths(repo)).toEqual(['README.md', 'old.txt'])
    expect(git(repo, ['ls-tree', '--name-only', 'HEAD']).trim()).toBe('')
  })

  itGit('skips a path missing from disk and from HEAD instead of failing the commit', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'feature.txt'), 'feature\n')

    await commitFiles(repo, ['ghost.txt', 'feature.txt'], 'add feature')

    expect(committedPaths(repo)).toEqual(['feature.txt'])
  })

  itGit('refuses when nothing selected can be committed, leaving the index alone', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'other.txt'), 'other\n')
    git(repo, ['add', '--', 'other.txt'])

    await expect(commitFiles(repo, ['ghost.txt'], 'nothing')).rejects.toThrow(/nothing to commit/i)

    expect(commitCount(repo)).toBe('1')
    expect(stagedPaths(repo)).toEqual(['other.txt'])
  })

  itGit('force-adds a selected file inside a gitignored directory', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, '.gitignore'), 'build/\n')
    git(repo, ['add', '--', '.gitignore'])
    git(repo, ['commit', '-m', 'ignore build'])
    mkdirSync(join(repo, 'build'))
    writeFileSync(join(repo, 'build', 'keep.txt'), 'keep\n')

    await commitFiles(repo, ['build/keep.txt'], 'keep build file')

    expect(committedPaths(repo)).toEqual(['build/keep.txt'])
  })

  itGit('an amend also leaves an unselected staged path out', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'README.md'), 'initial\nupdated\n')
    writeFileSync(join(repo, 'secret.env'), 'TOKEN=x\n')
    git(repo, ['add', '--', 'secret.env'])

    await commitFiles(repo, ['README.md'], 'amended', false, { amend: true })

    expect(commitCount(repo)).toBe('1')
    expect(committedPaths(repo)).toEqual(['README.md', 'old.txt'])
    expect(stagedPaths(repo)).toEqual(['secret.env'])
  })

  /** `main` and `side` both change README.md, so merging or picking `side` conflicts. */
  function conflictingBranch(repo: string): void {
    git(repo, ['switch', '-c', 'side'])
    writeFileSync(join(repo, 'README.md'), 'side\n')
    git(repo, ['commit', '-am', 'side change'])
    git(repo, ['switch', 'main'])
    writeFileSync(join(repo, 'README.md'), 'main\n')
    git(repo, ['commit', '-am', 'main change'])
  }

  function resolveReadme(repo: string): void {
    writeFileSync(join(repo, 'README.md'), 'resolved\n')
    git(repo, ['add', '--', 'README.md'])
  }

  itGit('concludes a resolved merge, which git only allows as a whole-index commit', async () => {
    const repo = makeRepo()
    conflictingBranch(repo)
    expect(() => git(repo, ['merge', 'side'])).toThrow()
    resolveReadme(repo)

    await commitFiles(repo, ['README.md'], 'merge side')

    expect(git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ')).toHaveLength(
      3
    )
    expect(git(repo, ['show', 'HEAD:README.md'])).toBe('resolved\n')
  })

  itGit('refuses a merge commit while something unselected is staged', async () => {
    const repo = makeRepo()
    conflictingBranch(repo)
    expect(() => git(repo, ['merge', 'side'])).toThrow()
    resolveReadme(repo)
    writeFileSync(join(repo, 'secret.env'), 'TOKEN=x\n')
    git(repo, ['add', '--', 'secret.env'])

    await expect(commitFiles(repo, ['README.md'], 'merge side')).rejects.toThrow(/secret\.env/)

    expect(git(repo, ['rev-parse', '--verify', 'MERGE_HEAD']).trim()).not.toBe('')
    expect(stagedPaths(repo)).toEqual(['README.md', 'secret.env'])
  })

  itGit('concludes a resolved cherry-pick', async () => {
    const repo = makeRepo()
    conflictingBranch(repo)
    expect(() => git(repo, ['cherry-pick', 'side'])).toThrow()
    resolveReadme(repo)

    await commitFiles(repo, ['README.md'], 'pick side')

    expect(git(repo, ['log', '-1', '--format=%s']).trim()).toBe('pick side')
    expect(git(repo, ['show', 'HEAD:README.md'])).toBe('resolved\n')
  })

  itGit('commits both sides of a staged rename when the panel selects only its row', async () => {
    const repo = makeRepo()
    git(repo, ['mv', 'old.txt', 'new.txt'])
    writeFileSync(join(repo, 'other.txt'), 'other\n')
    git(repo, ['add', '--', 'other.txt'])

    // The panel lists a staged rename once, under its destination.
    const selection = await withRenameSources(repo, ['new.txt'])
    expect(selection).toEqual(['new.txt', 'old.txt'])
    await commitFiles(repo, selection, 'rename old to new')

    expect(committedPaths(repo)).toEqual(['new.txt', 'old.txt'])
    expect(git(repo, ['ls-tree', '--name-only', 'HEAD']).split('\n').filter(Boolean)).toEqual([
      'README.md',
      'new.txt',
    ])
    expect(stagedPaths(repo)).toEqual(['other.txt'])
  })

  itGit('adds no rename source for an unselected rename', async () => {
    const repo = makeRepo()
    git(repo, ['mv', 'old.txt', 'new.txt'])
    writeFileSync(join(repo, 'README.md'), 'changed\n')

    expect(await withRenameSources(repo, ['README.md'])).toEqual(['README.md'])
  })

  itGit('never stages a file recreated at a rename source, even an ignored one', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, '.gitignore'), 'old.txt\n')
    git(repo, ['add', '--', '.gitignore'])
    git(repo, ['commit', '-m', 'ignore old.txt'])
    git(repo, ['mv', 'old.txt', 'new.txt'])
    writeFileSync(join(repo, 'old.txt'), 'SECRET=1\n')

    const selection = await withRenameSources(repo, ['new.txt'])
    expect(selection).toEqual(['new.txt'])
    await commitFiles(repo, selection, 'rename old to new')

    // The rename's destination is committed; the recreated file is not.
    expect(git(repo, ['show', 'HEAD:new.txt'])).toBe('old\n')
    expect(git(repo, ['show', 'HEAD:old.txt'])).toBe('old\n')
    expect(() => git(repo, ['grep', 'SECRET', 'HEAD'])).toThrow()
  })

  itGit('commits a case-only rename, even on a case-insensitive disk', async () => {
    const repo = makeRepo()
    git(repo, ['mv', 'old.txt', 'Old.txt'])

    const selection = await withRenameSources(repo, ['Old.txt'])
    expect(selection).toEqual(['Old.txt', 'old.txt'])
    await commitFiles(repo, selection, 'capitalize old')

    expect(git(repo, ['ls-tree', '--name-only', 'HEAD']).split('\n').filter(Boolean)).toEqual([
      'Old.txt',
      'README.md',
    ])
    expect(stagedPaths(repo)).toEqual([])
  })

  itGit('commits a directory-case rename selected by its new path', async () => {
    const repo = makeRepo()
    mkdirSync(join(repo, 'Dir'))
    writeFileSync(join(repo, 'Dir', 'a.txt'), 'a\n')
    git(repo, ['add', '--', 'Dir/a.txt'])
    git(repo, ['commit', '-m', 'add Dir'])
    // Two steps, so the rename also works on a case-insensitive disk.
    git(repo, ['mv', 'Dir', 'tmp-dir'])
    git(repo, ['mv', 'tmp-dir', 'dir'])

    const selection = await withRenameSources(repo, ['dir/a.txt'])
    expect(selection).toEqual(['dir/a.txt', 'Dir/a.txt'])
    await commitFiles(repo, selection, 'lowercase dir')

    expect(git(repo, ['ls-tree', '-r', '--name-only', 'HEAD'])).toContain('dir/a.txt')
    expect(git(repo, ['ls-tree', '-r', '--name-only', 'HEAD'])).not.toContain('Dir/a.txt')
    expect(stagedPaths(repo)).toEqual([])
  })

  itGit('never reports success when git made no commit', async () => {
    const repo = makeRepo()
    const before = git(repo, ['rev-parse', 'HEAD'])

    // Git prints "nothing to commit" on stdout and exits 1, which simple-git does not reject.
    await expect(commitFiles(repo, ['README.md'], 'no change')).rejects.toThrow(
      /Nothing was committed/
    )

    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before)
  })

  itGit('says nothing was committed even when git also writes to stderr', async () => {
    const repo = makeRepo()
    // Any stderr output (a hook, a CRLF warning on Windows) makes simple-git reject with git's text.
    const hooks = join(repo, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "hook ran" >&2\nexit 0\n', {
      mode: 0o755,
    })
    const before = git(repo, ['rev-parse', 'HEAD'])

    await expect(commitFiles(repo, ['README.md'], 'no change')).rejects.toThrow(
      /Nothing was committed/
    )

    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before)
  })

  itGit("keeps git's own reason when a hook rejects the commit", async () => {
    const repo = makeRepo()
    const hooks = join(repo, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "lint failed" >&2\nexit 1\n', {
      mode: 0o755,
    })
    writeFileSync(join(repo, 'README.md'), 'changed\n')
    git(repo, ['add', '--', 'README.md'])

    await expect(commitFiles(repo, ['README.md'], 'blocked')).rejects.toThrow(/lint failed/)
    expect(commitCount(repo)).toBe('1')
  })

  itGit('refuses a case-only rename while something unselected is staged', async () => {
    const repo = makeRepo()
    git(repo, ['mv', 'old.txt', 'Old.txt'])
    writeFileSync(join(repo, 'secret.env'), 'TOKEN=x\n')
    git(repo, ['add', '--', 'secret.env'])

    const selection = await withRenameSources(repo, ['Old.txt'])
    await expect(commitFiles(repo, selection, 'capitalize old')).rejects.toThrow(/secret\.env/)

    expect(commitCount(repo)).toBe('1')
    expect(stagedPaths(repo)).toContain('secret.env')
  })

  // Only macOS keeps a decomposed name on disk and matches it by its precomposed form.
  const itMac = process.platform === 'darwin' ? itGit : it.skip
  itMac('commits a new file whose name is stored decomposed on disk', async () => {
    const repo = makeRepo()
    writeFileSync(join(repo, 'cafe\u0301.txt'), 'coffee\n')

    // Git, and so the panel, report the precomposed name.
    await commitFiles(repo, ['caf\u00e9.txt'], 'add cafe')

    expect(commitCount(repo)).toBe('2')
    expect(git(repo, ['ls-tree', '--name-only', 'HEAD'])).toContain('caf')
  })
})
