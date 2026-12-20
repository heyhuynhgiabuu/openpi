import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitStatus, getWorkspaceSummary } from '../electron/git/gitDiffStatus'
import { getGitFileDiff } from '../electron/git/gitFileDiff'
import {
  commitFiles,
  discardFile,
  revertHunk,
  stageFile,
  stageHunk,
  unstageFile,
  unstageHunk,
} from '../electron/git/gitMutations'
import { parsePorcelainZ } from '../electron/git/gitPrefix'
import { getGitBranchDiff, getGitStagedDiff } from '../electron/git/gitScopedDiffs'
import { splitRawPatch } from '../src/components/git/hunkUtils'
import { rmDirWithRetry } from './helpers/gitRepo'

/** Workspace = `sub/` inside a repo (#217): paths in and out are workspace-relative. */
let repo: string
let ws: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
const write = (rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), content)
}
const lines = (n: number, edit: Record<number, string> = {}) =>
  Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
const indexBlob = (rel: string) => git('show', `:${rel}`)

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-gitsub-')))
  ws = path.join(repo, 'sub')
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  write('sub/f.txt', lines(20))
  write('sub/gone.txt', 'bye\n')
  write('root.txt', 'root\n')
  write('outside/a.txt', 'move me\n')
  git('add', '.')
  git('commit', '-qm', 'init')
})
afterEach(() => rmDirWithRetry(repo))

describe('subfolder workspace: read path', () => {
  it('lists only workspace files, with workspace-relative paths and stats', async () => {
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    write('sub/new.txt', 'new\n')
    write('root.txt', 'changed\n')

    const status = await getGitStatus(ws)
    const byPath = Object.fromEntries(status.files.map((f) => [f.path, f]))
    expect(Object.keys(byPath).sort()).toEqual(['f.txt', 'new.txt'])
    expect(byPath['f.txt']).toMatchObject({ status: 'M', added: 1, removed: 1 })
  })

  it('shows only the in-workspace side of a rename across the boundary', async () => {
    git('mv', 'outside/a.txt', 'sub/a.txt')
    git('mv', 'sub/gone.txt', 'outside/gone.txt')
    const files = (await getGitStatus(ws)).files.map((f) => [f.path, f.status])
    expect(files.sort()).toEqual([
      ['a.txt', 'A'],
      ['gone.txt', 'D'],
    ])
    write('outside/gone.txt', 'edited after the move\n')
    const gone = (await getGitStatus(ws)).files.find((f) => f.path === 'gone.txt')
    expect(gone).toMatchObject({ status: 'D', staged: true, added: 0 })
  })

  it('reads unstaged, staged and untracked diffs for workspace paths', async () => {
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    git('add', 'sub/f.txt')
    write('sub/f.txt', lines(20, { 2: 'TWO', 19: 'NINETEEN' }))
    write('sub/new.txt', 'brand new\n')

    const unstaged = await getGitFileDiff(ws, 'f.txt', { scope: 'unstaged' })
    expect(unstaged.rawPatch).toContain('+++ b/f.txt')
    expect(unstaged.oldContent).toBe(lines(20, { 2: 'TWO' }))
    const staged = await getGitFileDiff(ws, 'f.txt', { scope: 'staged' })
    expect(staged.oldContent).toBe(lines(20))
    const untracked = await getGitFileDiff(ws, 'new.txt', { scope: 'unstaged' })
    expect(untracked.newContent).toBe('brand new\n')

    const all = await getGitStagedDiff(ws)
    expect(Object.keys(all ?? {})).toEqual(['f.txt'])
    expect(all?.['f.txt']?.rawPatch).toContain('+TWO')
  })

  it('limits the branch diff to the workspace with workspace-relative keys', async () => {
    git('checkout', '-q', '-b', 'feature')
    write('sub/f.txt', lines(20, { 5: 'FIVE' }))
    write('root.txt', 'feature\n')
    git('commit', '-qam', 'feature')
    const diff = await getGitBranchDiff(ws, 'main')
    expect(Object.keys(diff ?? {})).toEqual(['f.txt'])
    const summary = await getWorkspaceSummary(ws)
    expect(summary.branch).toBe('feature')
  })
})

describe('subfolder workspace: mutations', () => {
  it('stages a modified file (not git rm --cached) and a deleted one', async () => {
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    fs.rmSync(path.join(ws, 'gone.txt'))
    await stageFile(ws, 'f.txt')
    await stageFile(ws, 'gone.txt')
    expect(git('diff', '--cached', '--name-status').split('\n').sort()).toEqual([
      'D\tsub/gone.txt',
      'M\tsub/f.txt',
    ])
    await unstageFile(ws, 'f.txt')
    expect(git('diff', '--cached', '--name-only')).toBe('sub/gone.txt')
  })

  it('discards a workspace file', async () => {
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    await discardFile(ws, 'f.txt')
    expect(fs.readFileSync(path.join(ws, 'f.txt'), 'utf8')).toBe(lines(20))
  })

  it('commits only workspace paths and refuses when outside changes are staged', async () => {
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    write('root.txt', 'staged outside\n')
    git('add', 'root.txt')
    await expect(commitFiles(ws, ['f.txt'], 'msg')).rejects.toThrow(/root\.txt/)
    expect(git('rev-list', '--count', 'HEAD')).toBe('1')

    expect(git('diff', '--cached', '--name-only')).toBe('root.txt')

    git('reset', '-q', 'root.txt')
    await commitFiles(ws, ['f.txt'], 'msg')
    expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('sub/f.txt')
  })

  it('refuses outside staged changes even when the user sets diff.relative=true', async () => {
    git('config', 'diff.relative', 'true')
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    git('add', 'sub/f.txt')
    write('root.txt', 'staged outside\n')
    git('add', 'root.txt')
    await expect(commitFiles(ws, ['f.txt'], 'msg')).rejects.toThrow(/root\.txt/)

    git('reset', '-q', 'root.txt')
    await commitFiles(ws, ['f.txt'], 'msg')
    expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('sub/f.txt')
  })

  it('refuses to commit a rename into the workspace that would delete an outside file', async () => {
    git('mv', 'outside/a.txt', 'sub/a.txt')
    await expect(commitFiles(ws, ['a.txt'], 'msg')).rejects.toThrow(/outside\/a\.txt/)
    expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  })

  it('stages, unstages and reverts a single hunk', async () => {
    write('sub/f.txt', lines(20, { 2: 'TWO', 19: 'NINETEEN' }))
    const diff = await getGitFileDiff(ws, 'f.txt', { scope: 'unstaged' })
    const [first, second] = splitRawPatch(diff.rawPatch)
    if (!first || !second) throw new Error('expected two hunks')

    expect(first.endsWith('\n')).toBe(false)
    expect(await stageHunk(ws, 'f.txt', first)).toMatchObject({ ok: true })
    expect(indexBlob('sub/f.txt')).toBe(lines(20, { 2: 'TWO' }).trimEnd())
    expect(await unstageHunk(ws, 'f.txt', first)).toMatchObject({ ok: true })
    expect(indexBlob('sub/f.txt')).toBe(lines(20).trimEnd())

    expect(await revertHunk(ws, 'f.txt', second)).toMatchObject({ ok: true })
    expect(fs.readFileSync(path.join(ws, 'f.txt'), 'utf8')).toBe(lines(20, { 2: 'TWO' }))
  })

  it('rejects pathspecs that would leave the workspace', async () => {
    await expect(stageFile(ws, '../root.txt')).rejects.toThrow()
    await expect(stageFile(ws, '/etc/hosts')).rejects.toThrow()
    await expect(stageHunk(ws, '../root.txt', 'x')).rejects.toThrow()
  })
})

describe('workspace whose name has leading whitespace', () => {
  it('keeps " sub" distinct from its sibling "sub"', async () => {
    write(' sub/w.txt', 'w\n')
    git('add', '.')
    git('commit', '-qm', 'spaced')
    const spaced = path.join(repo, ' sub')
    write(' sub/w.txt', 'W\n')
    write('sub/f.txt', lines(20, { 2: 'TWO' }))
    git('add', 'sub/f.txt')

    expect((await getGitStatus(spaced)).files.map((f) => f.path)).toEqual(['w.txt'])
    await expect(commitFiles(spaced, ['w.txt'], 'msg')).rejects.toThrow(/sub\/f\.txt/)
  })
})

describe('parsePorcelainZ', () => {
  it('reads a worktree rename from a real intent-to-add move', async () => {
    write('ab ef.txt', 'same content here\n')
    git('add', '.')
    git('commit', '-qm', 'src')
    fs.renameSync(path.join(repo, 'ab ef.txt'), path.join(repo, 'd.txt'))
    git('add', '-N', 'd.txt')
    // Raw output: the trimming `git()` helper would eat the leading space of ' R d.txt'.
    const raw = execFileSync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
      cwd: repo,
      encoding: 'utf8',
    })
    expect(raw).toContain(' R d.txt\0ab ef.txt\0')
    const entries = parsePorcelainZ(raw)
    expect(entries.find((e) => e.path === 'd.txt')).toMatchObject({ from: 'ab ef.txt' })
    expect(entries.some((e) => e.path === 'ef.txt' || e.path === 'b ef.txt')).toBe(false)
  })

  it('keeps paths verbatim and reads rename/copy sources', () => {
    const out =
      ' M  sub/w.txt\0R  sub/new.txt\0outside/old.txt\0C  b.txt\0ab cd.txt\0 R d.txt\0ab ef.txt\0?? x y\0'
    expect(parsePorcelainZ(out)).toEqual([
      { index: ' ', working_dir: 'M', path: ' sub/w.txt' },
      { index: 'R', working_dir: ' ', path: 'sub/new.txt', from: 'outside/old.txt' },
      { index: 'C', working_dir: ' ', path: 'b.txt', from: 'ab cd.txt' },
      { index: ' ', working_dir: 'R', path: 'd.txt', from: 'ab ef.txt' },
      { index: '?', working_dir: '?', path: 'x y' },
    ])
  })
})
