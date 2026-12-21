import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getGitCommitDiff } from '../electron/git/gitFileDiff'
import { readWorkspaceFileBounded } from '../electron/services/workspacePath'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

describe('subfolder commit diff scoping and bounded file preview reads', () => {
  it('excludes sibling files outside a subfolder workspace in getGitCommitDiff', async () => {
    const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-commit-sub-')))
    dirs.push(repo)
    const appDir = path.join(repo, 'app')
    fs.mkdirSync(appDir, { recursive: true })
    git(repo, 'init', '-b', 'main')
    git(repo, 'config', 'user.email', 'test@example.com')
    git(repo, 'config', 'user.name', 'Test User')
    fs.writeFileSync(path.join(repo, 'sibling.txt'), 'base\n')
    fs.writeFileSync(path.join(appDir, 'ok.txt'), 'base\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'base')

    fs.writeFileSync(path.join(repo, 'sibling.txt'), 'SIBLING_ONLY_DATA\n')
    fs.writeFileSync(path.join(appDir, 'ok.txt'), 'APP_DATA\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'both')
    const hash = git(repo, 'rev-parse', 'HEAD')

    const diff = await getGitCommitDiff(appDir, hash)
    expect(diff.rawPatch).toContain('APP_DATA')
    expect(diff.rawPatch).toContain('diff --git a/ok.txt b/ok.txt')
    expect(diff.rawPatch).not.toContain('SIBLING_ONLY_DATA')
    expect(diff.rawPatch).not.toContain('sibling.txt')
  })

  it('reads only up to maxBytes and reports full size and truncation', () => {
    const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-bounded-read-')))
    dirs.push(ws)
    const bigFile = path.join(ws, 'big.log')
    fs.writeFileSync(bigFile, 'A'.repeat(2_000))

    const truncated = readWorkspaceFileBounded(bigFile, ws, 128)
    expect(truncated.size).toBe(2_000)
    expect(truncated.truncated).toBe(true)
    expect(truncated.content.length).toBe(128)

    const exact = readWorkspaceFileBounded(bigFile, ws, 2_000)
    expect(exact.size).toBe(2_000)
    expect(exact.truncated).toBe(false)
    expect(exact.content.length).toBe(2_000)

    const utf8File = path.join(ws, 'utf8.txt')
    fs.writeFileSync(utf8File, 'a报告')
    const utf8Cut = readWorkspaceFileBounded(utf8File, ws, 3)
    expect(utf8Cut.truncated).toBe(true)
    expect(utf8Cut.content).toBe('a')
  })
})
