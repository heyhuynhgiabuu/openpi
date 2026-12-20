import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rmDirWithRetry } from './helpers/gitRepo'

// Simulate a wrong prefix: without --directory, `git apply` from a subfolder skips the patch and
// still exits 0. The postcondition must turn that into a failure.
vi.mock('../electron/git/gitPrefix', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../electron/git/gitPrefix')>()),
  getWorkspacePrefix: async () => '',
}))

const { stageHunk } = await import('../electron/git/gitHunkMutations')

let repo = ''
afterEach(() => rmDirWithRetry(repo))

describe('hunk apply postcondition', () => {
  it('reports failure when git apply skips the patch instead of applying it', async () => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-hunkpost-')))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    git('init', '-q')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    fs.mkdirSync(path.join(repo, 'sub'))
    fs.writeFileSync(path.join(repo, 'sub', 'f.txt'), 'a\nb\nc\n')
    git('add', '.')
    git('commit', '-qm', 'init')
    fs.writeFileSync(path.join(repo, 'sub', 'f.txt'), 'a\nB\nc\n')
    const patch = execFileSync('git', ['diff', '--relative'], {
      cwd: path.join(repo, 'sub'),
      encoding: 'utf8',
    })

    const result = await stageHunk(path.join(repo, 'sub'), 'f.txt', patch)

    expect(result).toMatchObject({ ok: false, output: 'Patch did not change f.txt.' })
    expect(git('diff', '--cached', '--name-only')).toBe('')
  })
})
