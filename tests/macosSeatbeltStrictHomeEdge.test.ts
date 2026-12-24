import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildMacosSeatbeltProfile,
  ensureSandboxTmpDir,
  escapeSeatbeltString,
  MACOS_SANDBOX_EXEC_PATH,
} from '../server/services/macosSandbox'
import { resolveWorkspaceGitMetadata } from '../server/services/sandboxPaths'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('macOS Seatbelt strictHomeReads edge hardening', () => {
  it('rejects malicious .git pointers targeting non-git personal folders and top-level denied dirs', () => {
    const home = makeTempDir('coca-seatbelt-gitptr-')
    const docs = path.join(home, 'Documents')
    const project = path.join(home, 'project')
    const tmpBase = makeTempDir('coca-seatbelt-gptmp-')
    fs.mkdirSync(docs, { recursive: true })
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(docs, 'tax.pdf'), 'PRIVATE')
    fs.writeFileSync(path.join(project, '.git'), `gitdir: ${docs}\n`)

    expect(resolveWorkspaceGitMetadata(project).gitDirs).toEqual([])

    // Even if a caller passes a genuine-looking gitDir equal to ~/Documents directly,
    // strictHomeReads must never re-allow the top-level denied personal folder.
    fs.writeFileSync(path.join(docs, 'HEAD'), 'ref: refs/heads/main\n')
    fs.mkdirSync(path.join(docs, 'objects'), { recursive: true })
    const tmp = ensureSandboxTmpDir(project, tmpBase)
    const profile = buildMacosSeatbeltProfile({
      workspacePath: project,
      sandboxTmpDir: tmp,
      homeDir: home,
      strictHomeReads: true,
    })
    const escapedDocs = escapeSeatbeltString(docs).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    expect(profile).not.toMatch(new RegExp(`\\(allow file-read\\* [^\\n]*"${escapedDocs}"`))
  })

  it.skipIf(process.platform !== 'darwin')(
    'kernel-denies APFS case variants, iCloud/media/cookie dirs, and malicious gitdir pointers while allowing real worktrees',
    () => {
      const home = makeTempDir('coca-seatbelt-ci-')
      const tmpBase = makeTempDir('coca-seatbelt-citmp-')
      const docs = path.join(home, 'Documents')
      const iCloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
      const movies = path.join(home, 'Movies')
      const cookies = path.join(home, 'Library', 'Cookies')
      const groupContainers = path.join(home, 'Library', 'Group Containers')
      const project = path.join(home, 'project')
      for (const dir of [docs, iCloud, movies, cookies, groupContainers, project]) {
        fs.mkdirSync(dir, { recursive: true })
      }
      fs.writeFileSync(path.join(docs, 'secret.txt'), 'TOP_SECRET')
      fs.writeFileSync(path.join(iCloud, 'notes.md'), 'ICLOUD_SECRET')
      fs.writeFileSync(path.join(movies, 'clip.mp4'), 'MOVIE_SECRET')
      fs.writeFileSync(path.join(cookies, 'Cookies.binarycookies'), 'COOKIE_SECRET')
      fs.writeFileSync(path.join(groupContainers, 'secret.txt'), 'GROUP_SECRET')
      fs.writeFileSync(path.join(project, '.git'), `gitdir: ${docs}\n`)

      const tmp = ensureSandboxTmpDir(project, tmpBase)
      const profile = buildMacosSeatbeltProfile({
        workspacePath: project,
        sandboxTmpDir: tmp,
        homeDir: home,
        strictHomeReads: true,
      })
      const runCat = (target: string) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', '/bin/cat', target], {
          encoding: 'utf8',
        })
      const expectDenied = (target: string) => {
        const res = runCat(target)
        expect(res.status, `expected deny for ${target}`).not.toBe(0)
        expect(res.stderr, `expected EPERM for ${target}`).toMatch(/Operation not permitted/i)
      }

      // Case-insensitive APFS path variants must all stay kernel-denied via vnode-level subpath matching.
      expectDenied(path.join(home, 'Documents', 'secret.txt'))
      expectDenied(path.join(home, 'documents', 'secret.txt'))
      expectDenied(path.join(home, 'DOCUMENTS', 'secret.txt'))
      expectDenied(path.join(home, 'DoCuMeNtS', 'secret.txt'))
      expectDenied(path.join(iCloud, 'notes.md'))
      expectDenied(path.join(movies, 'clip.mp4'))
      expectDenied(path.join(cookies, 'Cookies.binarycookies'))
      expectDenied(path.join(groupContainers, 'secret.txt'))

      // Real linked git worktree must remain functional.
      const mainRepo = path.join(home, 'main-repo')
      const wtDir = path.join(home, 'wt-ok')
      fs.mkdirSync(mainRepo, { recursive: true })
      execFileSync('git', ['init'], { cwd: mainRepo, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo })
      fs.writeFileSync(path.join(mainRepo, 'ok.txt'), 'OK')
      execFileSync('git', ['add', 'ok.txt'], { cwd: mainRepo })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'ignore' })
      execFileSync('git', ['worktree', 'add', '-b', 'wt', wtDir], {
        cwd: mainRepo,
        stdio: 'ignore',
      })
      const wtTmp = ensureSandboxTmpDir(wtDir, tmpBase)
      const wtProfile = buildMacosSeatbeltProfile({
        workspacePath: wtDir,
        sandboxTmpDir: wtTmp,
        homeDir: home,
        strictHomeReads: true,
      })
      const wtStatus = spawnSync(
        MACOS_SANDBOX_EXEC_PATH,
        ['-p', wtProfile, '--', 'git', 'status', '--short'],
        { cwd: wtDir, encoding: 'utf8' }
      )
      expect(wtStatus.status).toBe(0)
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'keeps extraReadOnlyDirs readable when nested inside hardProtectedRoots and a denied personal dir',
    () => {
      const home = makeTempDir('coca-seatbelt-att-')
      const tmpBase = makeTempDir('coca-seatbelt-att-tmp-')
      const docs = path.join(home, 'Documents')
      const cocaDataDir = path.join(docs, 'coca-data')
      const convAttachDir = path.join(cocaDataDir, 'attachments', 'conv-1')
      const project = path.join(home, 'project')
      for (const dir of [convAttachDir, project]) fs.mkdirSync(dir, { recursive: true })
      const docSecret = path.join(docs, 'secret.txt')
      const dbSecret = path.join(cocaDataDir, 'openpi.sqlite')
      const attachFile = path.join(convAttachDir, 'note.txt')
      fs.writeFileSync(docSecret, 'DOC_SECRET')
      fs.writeFileSync(dbSecret, 'DB_SECRET')
      fs.writeFileSync(attachFile, 'ATTACHMENT_OK')

      const tmp = ensureSandboxTmpDir(project, tmpBase)
      const profile = buildMacosSeatbeltProfile({
        workspacePath: project,
        sandboxTmpDir: tmp,
        homeDir: home,
        hardProtectedRoots: [cocaDataDir],
        extraReadOnlyDirs: [convAttachDir],
        strictHomeReads: true,
      })
      const runCat = (target: string) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', '/bin/cat', target], {
          encoding: 'utf8',
        })
      const allowed = runCat(attachFile)
      expect(allowed.status).toBe(0)
      expect(allowed.stdout).toBe('ATTACHMENT_OK')
      for (const deniedTarget of [docSecret, dbSecret]) {
        const res = runCat(deniedTarget)
        expect(res.status, `expected deny for ${deniedTarget}`).not.toBe(0)
        expect(res.stderr).toMatch(/Operation not permitted/i)
      }
    }
  )
})
