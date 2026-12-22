import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getFileTree,
  getGitHistory,
  getGitRefs,
  getGitRemoteUrl,
  getGitStatus,
} from '../electron/git/gitHost'
import { isExistingNonGitDir, isNotGitRepoError } from '../electron/git/gitInternal'
import { gitHistoryResultSchema, gitRefsResultSchema } from '../src/lib/ipc'

let tmp: string | null = null

function makeNonGitWorkspace(): string {
  tmp = mkdtempSync(join(tmpdir(), 'openpi-non-git-'))
  return tmp
}

afterEach(() => {
  if (tmp) {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    tmp = null
  }
})

describe('non-git workspace file tree, refs, and history', () => {
  it('traverses breadth-first so large early subdirectories do not starve top-level entries', () => {
    const cwd = makeNonGitWorkspace()
    mkdirSync(join(cwd, '.aaa'), { recursive: true })
    for (let i = 0; i < 12; i++) {
      writeFileSync(join(cwd, '.aaa', `f${i}.txt`), String(i))
    }
    mkdirSync(join(cwd, 'zzz'), { recursive: true })
    writeFileSync(join(cwd, 'zzz', 'nested.txt'), 'nested')
    writeFileSync(join(cwd, 'top.txt'), 'top')

    const tree = getFileTree(cwd, 12, 6)
    expect(tree.children.map((n) => n.name)).toEqual(['.aaa', 'zzz', 'top.txt'])
  })

  it('returns empty refs cleanly for a non-git directory', async () => {
    const nonGitDir = makeNonGitWorkspace()
    const refs = await getGitRefs(nonGitDir)
    expect(gitRefsResultSchema.parse(refs)).toEqual({ branches: [], stashes: [] })
  })

  it('returns empty history cleanly for a non-git directory', async () => {
    const nonGitDir = makeNonGitWorkspace()
    const history = await getGitHistory(nonGitDir, '', 10)
    expect(gitHistoryResultSchema.parse(history)).toEqual({ graphRows: [], commits: [] })
  })

  it('detects existing non-git directories and returns null remote URL cleanly', async () => {
    const nonGitDir = makeNonGitWorkspace()
    expect(isExistingNonGitDir(nonGitDir)).toBe(true)
    expect(isExistingNonGitDir(join(nonGitDir, 'does-not-exist'))).toBe(false)
    await expect(getGitRemoteUrl(nonGitDir)).resolves.toBeNull()
    await expect(getGitStatus(nonGitDir)).rejects.toSatisfy(isNotGitRepoError)

    mkdirSync(join(nonGitDir, '.git'))
    expect(isExistingNonGitDir(nonGitDir)).toBe(false)
  })

  it('recognizes bare repositories so remote URLs remain readable', async () => {
    const bareDir = makeNonGitWorkspace()
    execFileSync('git', ['init', '--bare'], { cwd: bareDir, stdio: 'ignore' })
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/bare.git'], {
      cwd: bareDir,
      stdio: 'ignore',
    })
    expect(isExistingNonGitDir(bareDir)).toBe(false)
    await expect(getGitRemoteUrl(bareDir)).resolves.toBe('https://github.com/example/bare.git')
  })
})
