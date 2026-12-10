import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkoutBranch } from '../electron/git/gitHost'
import { getGitRefs } from '../electron/git/gitHistory'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

describe('getGitRefs & checkoutBranch with linked worktrees', () => {
  it('marks only the active worktree branch as current and flags branches owned by other worktrees', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-wt-refs-')))
    tempDirs.push(base)
    const repo = path.join(base, 'repo')
    const wt1 = path.join(base, 'wt-1')
    const wt2 = path.join(base, 'wt-2')
    fs.mkdirSync(repo, { recursive: true })

    git(repo, ['init', '-b', 'main'])
    git(repo, ['config', 'user.email', 'test@openpi.local'])
    git(repo, ['config', 'user.name', 'OpenPi Test'])
    fs.writeFileSync(path.join(repo, 'README.md'), '# test\n')
    git(repo, ['add', 'README.md'])
    git(repo, ['commit', '-m', 'init'])
    git(repo, ['branch', 'free-branch'])
    git(repo, ['worktree', 'add', '-b', 'openpi/wt-one', wt1, 'main'])
    git(repo, ['worktree', 'add', '-b', 'openpi/wt-two', wt2, 'main'])

    const refs = await getGitRefs(wt1)
    const byName = new Map(refs.branches.map((b) => [b.name, b]))

    expect(byName.get('openpi/wt-one')?.current).toBe(true)
    expect(byName.get('openpi/wt-one')?.worktreePath).toBeUndefined()
    expect(byName.get('openpi/wt-one')?.commit.length).toBeGreaterThanOrEqual(7)

    // `main` and `openpi/wt-two` are checked out in OTHER worktrees — never marked current!
    expect(byName.get('main')?.current).toBe(false)
    expect(byName.get('main')?.worktreePath).toBeTruthy()
    expect(byName.get('openpi/wt-two')?.current).toBe(false)
    expect(byName.get('openpi/wt-two')?.worktreePath).toBeTruthy()

    // Unchecked-out local branch has no worktreePath
    expect(byName.get('free-branch')?.current).toBe(false)
    expect(byName.get('free-branch')?.worktreePath).toBeUndefined()

    // Guarded checkoutBranch returns a clean human-readable message instead of raw `fatal:`
    const blocked = await checkoutBranch(wt1, 'openpi/wt-two')
    expect(blocked.ok).toBe(false)
    expect(blocked.output).toContain('already checked out in another worktree')
    expect(blocked.output).not.toContain('fatal:')
  })
})
