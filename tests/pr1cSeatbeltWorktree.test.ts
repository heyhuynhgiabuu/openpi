import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildMacosSeatbeltProfile,
  ensureSandboxTmpDir,
  MACOS_SANDBOX_EXEC_PATH,
} from '../server/services/macosSandbox'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1c macOS Seatbelt linked worktree isolation', () => {
  it.skipIf(process.platform !== 'darwin')(
    'allows git status/log inside linked worktree under strictHomeReads while denying personal reads and .git writes',
    () => {
      const home = makeTempDir('coca-wt-sb-home-')
      const tmpBase = makeTempDir('coca-wt-sb-tmp-')
      const docs = path.join(home, 'Documents')
      const repo = path.join(docs, 'repo')
      const wtDir = path.join(home, '.coca-worktrees', 'repo-abc12345')
      fs.mkdirSync(repo, { recursive: true })
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
      fs.writeFileSync(path.join(repo, 'README.md'), '# hello\n')
      execFileSync('git', ['add', 'README.md'], { cwd: repo })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })
      fs.writeFileSync(path.join(docs, 'private.txt'), 'SECRET')
      fs.mkdirSync(path.dirname(wtDir), { recursive: true })
      execFileSync('git', ['worktree', 'add', '-b', 'coca/abc12345', wtDir, 'HEAD'], {
        cwd: repo,
        stdio: 'ignore',
      })
      const tmp = ensureSandboxTmpDir(wtDir, tmpBase)
      const profile = buildMacosSeatbeltProfile({
        workspacePath: wtDir,
        sandboxTmpDir: tmp,
        homeDir: home,
        strictHomeReads: true,
      })
      const run = (cmd: string, args: string[]) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', cmd, ...args], {
          cwd: wtDir,
          encoding: 'utf8',
        })
      expect(run('git', ['status', '--porcelain']).status).toBe(0)
      expect(run('git', ['log', '-1', '--oneline']).status).toBe(0)
      const okFile = path.join(wtDir, 'ok.txt')
      expect(run('/bin/sh', ['-c', `printf ok > "${okFile}"`]).status).toBe(0)
      expect(fs.readFileSync(okFile, 'utf8')).toBe('ok')
      const readSecret = run('/bin/cat', [path.join(docs, 'private.txt')])
      expect(readSecret.status).not.toBe(0)
      expect(readSecret.stderr).toMatch(/Operation not permitted/i)
      const readRepoFile = run('/bin/cat', [path.join(repo, 'README.md')])
      expect(readRepoFile.status).not.toBe(0)
      expect(readRepoFile.stderr).toMatch(/Operation not permitted/i)
      const repoGitPwn = path.join(repo, '.git', 'pwn')
      const writeGit = run('/bin/sh', ['-c', `printf x > "${repoGitPwn}"`])
      expect(writeGit.status).not.toBe(0)
      expect(writeGit.stderr).toMatch(/Operation not permitted/i)
      expect(fs.existsSync(repoGitPwn)).toBe(false)
      const wtGitEntry = fs.readFileSync(path.join(wtDir, '.git'), 'utf8').trim()
      const wtAdminDir = wtGitEntry.replace(/^gitdir:\s*/, '')
      const wtAdminPwn = path.join(wtAdminDir, 'pwn')
      const writeWtGit = run('/bin/sh', ['-c', `printf x > "${wtAdminPwn}"`])
      expect(writeWtGit.status).not.toBe(0)
      expect(writeWtGit.stderr).toMatch(/Operation not permitted/i)
      expect(fs.existsSync(wtAdminPwn)).toBe(false)
      const writeDotGitFile = run('/bin/sh', ['-c', `printf x > "${path.join(wtDir, '.git')}"`])
      expect(writeDotGitFile.status).not.toBe(0)
      expect(writeDotGitFile.stderr).toMatch(/Operation not permitted/i)
    }
  )
})
