import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

/** A repo with one commit holding `f.txt` ("a") and `g.txt` ("g"), under `sub/` when asked. */
function makeRepo(dir = ''): { repo: string; cwd: string } {
  tmp = mkdtempSync(join(tmpdir(), 'openpi-commit-index-'))
  const cwd = join(tmp, dir)
  git(tmp, ['init', '-b', 'main'])
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'f.txt'), 'a\n')
  writeFileSync(join(cwd, 'g.txt'), 'g\n')
  git(cwd, ['add', '--', 'f.txt', 'g.txt'])
  git(cwd, ['commit', '-m', 'initial'])
  return { repo: tmp, cwd }
}

const show = (cwd: string, spec: string) => git(cwd, ['show', spec])
const stagedPaths = (cwd: string) =>
  git(cwd, ['diff', '--cached', '--name-only', '--relative']).split('\n').filter(Boolean)
const unstagedPaths = (cwd: string) =>
  git(cwd, ['diff', '--name-only', '--relative']).split('\n').filter(Boolean)

afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  tmp = null
})

describe('commitFiles keeps hunk-level staging (#262)', () => {
  const itGit = (name: string, fn: () => Promise<void>) => it(name, fn, GIT_TEST_TIMEOUT_MS)

  itGit('commits only the staged hunks of a selected file, leaving the rest unstaged', async () => {
    const { cwd } = makeRepo()
    writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\n')
    git(cwd, ['add', '--', 'f.txt'])
    writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\nunstaged\n')

    await commitFiles(cwd, ['f.txt'], 'staged part')

    expect(show(cwd, 'HEAD:f.txt')).toBe('a\nstaged\n')
    expect(stagedPaths(cwd)).toEqual([])
    expect(unstagedPaths(cwd)).toEqual(['f.txt'])
  })

  itGit('still commits the whole working file when nothing of it is staged', async () => {
    const { cwd } = makeRepo()
    writeFileSync(join(cwd, 'f.txt'), 'a\nall\n')

    await commitFiles(cwd, ['f.txt'], 'whole file')

    expect(show(cwd, 'HEAD:f.txt')).toBe('a\nall\n')
    expect(unstagedPaths(cwd)).toEqual([])
  })

  itGit('keeps an unselected partially staged file exactly as staged', async () => {
    const { cwd } = makeRepo()
    writeFileSync(join(cwd, 'g.txt'), 'g\nstaged\n')
    git(cwd, ['add', '--', 'g.txt'])
    writeFileSync(join(cwd, 'g.txt'), 'g\nstaged\nunstaged\n')
    writeFileSync(join(cwd, 'f.txt'), 'a\nmine\n')

    await commitFiles(cwd, ['f.txt'], 'only f')

    expect(git(cwd, ['show', '--name-only', '--format=', 'HEAD']).trim()).toBe('f.txt')
    expect(show(cwd, ':g.txt')).toBe('g\nstaged\n')
    expect(show(cwd, 'HEAD:g.txt')).toBe('g\n')
  })

  itGit('works from a subfolder workspace and mixes staged and unstaged selections', async () => {
    const { cwd } = makeRepo('pkg/app')
    writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\n')
    git(cwd, ['add', '--', 'f.txt'])
    writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\nunstaged\n')
    writeFileSync(join(cwd, 'g.txt'), 'g\nwhole\n')

    await commitFiles(cwd, ['f.txt', 'g.txt'], 'mixed')

    expect(show(cwd, 'HEAD:./f.txt')).toBe('a\nstaged\n')
    expect(show(cwd, 'HEAD:./g.txt')).toBe('g\nwhole\n')
    expect(unstagedPaths(cwd)).toEqual(['f.txt'])
  })

  itGit('amends with the staged hunks only', async () => {
    const { cwd } = makeRepo()
    writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\n')
    git(cwd, ['add', '--', 'f.txt'])
    writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\nunstaged\n')

    await commitFiles(cwd, ['f.txt'], 'initial, amended', false, { amend: true })

    expect(git(cwd, ['rev-list', '--count', 'HEAD']).trim()).toBe('1')
    expect(show(cwd, 'HEAD:f.txt')).toBe('a\nstaged\n')
    expect(show(cwd, 'HEAD:g.txt')).toBe('g\n')
  })

  itGit('makes the first commit on an unborn branch from staged content', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'openpi-commit-index-'))
    const cwd = tmp
    git(cwd, ['init', '-b', 'main'])
    writeFileSync(join(cwd, 'f.txt'), 'first\n')
    git(cwd, ['add', '--', 'f.txt'])
    writeFileSync(join(cwd, 'f.txt'), 'first\nlater\n')

    await commitFiles(cwd, ['f.txt'], 'root')

    expect(show(cwd, 'HEAD:f.txt')).toBe('first\n')
  })

  itGit('commits the resolved file after a conflict outside a merge (stash pop)', async () => {
    const { cwd } = makeRepo()
    writeFileSync(join(cwd, 'f.txt'), 'a\nstashed\n')
    git(cwd, ['stash', 'push', '--', 'f.txt'])
    writeFileSync(join(cwd, 'f.txt'), 'a\ncommitted\n')
    git(cwd, ['commit', '-am', 'diverge'])
    expect(() => git(cwd, ['stash', 'pop'])).toThrow()
    expect(git(cwd, ['ls-files', '-u']).trim()).not.toBe('')
    writeFileSync(join(cwd, 'f.txt'), 'a\nresolved\n')

    await commitFiles(cwd, ['f.txt'], 'resolve')

    expect(show(cwd, 'HEAD:f.txt')).toBe('a\nresolved\n')
    expect(git(cwd, ['ls-files', '-u']).trim()).toBe('')
  })

  itGit('commits a file that replaced a same-named file with a directory', async () => {
    const { cwd } = makeRepo()
    unlinkSync(join(cwd, 'g.txt'))
    mkdirSync(join(cwd, 'g.txt'))
    writeFileSync(join(cwd, 'g.txt', 'inner'), 'inner\n')

    await commitFiles(cwd, ['g.txt/inner'], 'file to dir')

    expect(git(cwd, ['ls-tree', '-r', '--name-only', 'HEAD']).trim().split('\n')).toEqual([
      'f.txt',
      'g.txt/inner',
    ])
  })

  itGit('an amend whose selection is empty never sweeps in the staged index', async () => {
    const { cwd } = makeRepo()
    writeFileSync(join(cwd, 'secret.txt'), 'TOKEN=x\n')
    git(cwd, ['add', '--', 'secret.txt'])

    await commitFiles(cwd, ['ghost.txt'], 'reworded', false, { amend: true })

    expect(git(cwd, ['log', '-1', '--format=%s']).trim()).toBe('reworded')
    expect(git(cwd, ['ls-tree', '--name-only', 'HEAD']).trim().split('\n')).toEqual([
      'f.txt',
      'g.txt',
    ])
    expect(stagedPaths(cwd)).toEqual(['secret.txt'])
  })

  // Windows does not allow a directory name ending in a space.
  it.skipIf(process.platform === 'win32')(
    'commits in a repository whose directory name ends with a space',
    async () => {
      const { cwd } = makeRepo('trailing ')
      git(cwd, ['init', '-b', 'main'])
      git(cwd, ['add', '--', 'f.txt', 'g.txt'])
      git(cwd, ['commit', '-m', 'inner'])
      writeFileSync(join(cwd, 'f.txt'), 'a\nstaged\n')
      git(cwd, ['add', '--', 'f.txt'])

      await commitFiles(cwd, ['f.txt'], 'spaced')

      expect(show(cwd, 'HEAD:f.txt')).toBe('a\nstaged\n')
    },
    GIT_TEST_TIMEOUT_MS
  )

  itGit('leaves no temporary index behind, even when the commit fails', async () => {
    const { repo, cwd } = makeRepo()
    const hooks = join(repo, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "lint failed" >&2\nexit 1\n', {
      mode: 0o755,
    })
    writeFileSync(join(cwd, 'f.txt'), 'a\nblocked\n')

    await expect(commitFiles(cwd, ['f.txt'], 'blocked')).rejects.toThrow(/lint failed/)

    const leftovers = readdirSync(join(repo, '.git')).filter((name) => name.includes('openpi'))
    expect(leftovers).toEqual([])
  })
})
