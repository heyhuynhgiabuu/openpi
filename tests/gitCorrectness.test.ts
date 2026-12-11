import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getGitFileDiff } from '../electron/git/gitFileDiff'
import { getGitHistory } from '../electron/git/gitHistory'
import { parseNumstatByCommit } from '../electron/git/gitHistoryStats'

let repo: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
const write = (rel: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), content)
}

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-gitfix-')))
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  git('config', 'commit.gpgsign', 'false')
})
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

describe('git history stats', () => {
  it('sums numstat per commit, including the root commit and binary files', async () => {
    write('a.txt', 'a1\na2\na3\n')
    write('b.txt', 'b1\n')
    git('add', '.')
    git('commit', '-qm', 'root')
    write('a.txt', 'a1\nA2\na3\na4\n')
    write('img.bin', Buffer.from([0, 1, 2, 0, 255]))
    git('add', '.')
    git('commit', '-qm', 'second')
    git('rm', '-q', 'b.txt')
    git('commit', '-qm', 'third')

    const { commits } = await getGitHistory(repo)
    const byMessage = Object.fromEntries(commits.map((c) => [c.message, c.stats]))
    expect(byMessage).toEqual({
      root: '4 insertions(+), 0 deletions(-)',
      second: '2 insertions(+), 1 deletion(-)',
      third: '0 insertions(+), 1 deletion(-)',
    })
  })

  it('omits commits without numstat lines and ignores malformed lines', () => {
    const out = '\x1eaaa\n\n1\t2\tx.ts\n3\t0\ty.ts\n\x1ebbb\n\n\x1eccc\n-\t-\timg.png\ngarbage\n'
    expect(parseNumstatByCommit(out)).toEqual(
      new Map([
        ['aaa', '4 insertions(+), 2 deletions(-)'],
        ['ccc', '0 insertions(+), 0 deletions(-)'],
      ])
    )
  })
})

describe('unstaged diff base', () => {
  it('uses the index, not HEAD, as the old side for a partially staged file', async () => {
    write('f.txt', 'one\ntwo\nthree\n')
    git('add', '.')
    git('commit', '-qm', 'init')
    write('f.txt', 'ONE\ntwo\nthree\n')
    git('add', 'f.txt')
    write('f.txt', 'ONE\ntwo\nTHREE\n')

    const unstaged = await getGitFileDiff(repo, 'f.txt', { scope: 'unstaged' })
    expect(unstaged.oldContent).toBe('ONE\ntwo\nthree\n')
    expect(unstaged.newContent).toBe('ONE\ntwo\nTHREE\n')

    const staged = await getGitFileDiff(repo, 'f.txt', { scope: 'staged' })
    expect(staged.oldContent).toBe('one\ntwo\nthree\n')
    expect(staged.newContent).toBe('ONE\ntwo\nthree\n')
  })
})
