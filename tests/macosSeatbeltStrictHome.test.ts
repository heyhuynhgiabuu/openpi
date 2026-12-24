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

describe('macOS Seatbelt strictHomeReads', () => {
  it('leaves default profile unchanged when strictHomeReads is false or omitted', () => {
    const base = makeTempDir('coca-seatbelt-default-')
    const ws = path.join(base, 'ws')
    fs.mkdirSync(ws)
    const tmp = ensureSandboxTmpDir(ws, base)
    const omitted = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: tmp,
      homeDir: base,
    })
    const disabled = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: tmp,
      homeDir: base,
      strictHomeReads: false,
    })
    expect(omitted).toBe(disabled)
    expect(omitted).not.toContain(escapeSeatbeltString(path.join(base, 'Library/Keychains')))
  })

  it('orders personal-dir denies before workspace re-allow and keeps secret denies last', () => {
    const home = makeTempDir('coca-seatbelt-order-')
    const ws = path.join(home, 'Documents', 'test-ws')
    const tmpBase = makeTempDir('coca-seatbelt-tmp-')
    fs.mkdirSync(ws, { recursive: true })
    const tmp = ensureSandboxTmpDir(ws, tmpBase)
    const profile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: tmp,
      homeDir: home,
      strictHomeReads: true,
    })
    const personalDenyIdx = profile.indexOf(escapeSeatbeltString(path.join(home, 'Library/Safari')))
    const wsAllowIdx = profile.indexOf(`(allow file-read* (subpath "${escapeSeatbeltString(ws)}")`)
    const envDenyIdx = profile.indexOf(
      '(deny file-read* file-write* file-link file-clone (regex #"/\\.[eE][nN][vV]'
    )
    const hardDenyIdx = profile.lastIndexOf('(deny file-read* file-write* file-link file-clone')
    expect(personalDenyIdx).toBeGreaterThan(-1)
    expect(wsAllowIdx).toBeGreaterThan(personalDenyIdx)
    expect(envDenyIdx).toBeGreaterThan(wsAllowIdx)
    expect(hardDenyIdx).toBeGreaterThan(wsAllowIdx)
    // Dev toolchains preserved.
    expect(profile).not.toContain('.config/git')
    expect(profile).not.toContain('.nvm')
    expect(profile).not.toContain('.cargo')
    expect(profile).not.toContain('.rustup')
    expect(profile).not.toContain('.pyenv')
  })

  it.skipIf(process.platform !== 'darwin')(
    'enforces personal-dir deny while allowing workspace inside ~/Documents and still denying .env/id_rsa',
    () => {
      const home = makeTempDir('coca-seatbelt-real-')
      const tmpBase = makeTempDir('coca-seatbelt-rtmp-')
      const docs = path.join(home, 'Documents')
      const ws = path.join(docs, 'test-ws')
      const chrome = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
      const cfgGit = path.join(home, '.config', 'git')
      fs.mkdirSync(ws, { recursive: true })
      fs.mkdirSync(chrome, { recursive: true })
      fs.mkdirSync(cfgGit, { recursive: true })
      const secretDoc = path.join(docs, 'secret.txt')
      const chromeCookie = path.join(chrome, 'Cookies')
      const wsFile = path.join(ws, 'ok.txt')
      const wsEnv = path.join(ws, '.env')
      const wsKey = path.join(ws, 'id_rsa')
      const gitCfg = path.join(cfgGit, 'config')
      fs.writeFileSync(secretDoc, 'TOP_SECRET_DOC')
      fs.writeFileSync(chromeCookie, 'CHROME_COOKIE')
      fs.writeFileSync(wsFile, 'WS_OK')
      fs.writeFileSync(wsEnv, 'API_SECRET=1')
      fs.writeFileSync(wsKey, 'SSH_KEY')
      fs.writeFileSync(gitCfg, '[user]\nname = Test\n')

      const tmp = ensureSandboxTmpDir(ws, tmpBase)
      const profile = buildMacosSeatbeltProfile({
        workspacePath: ws,
        sandboxTmpDir: tmp,
        homeDir: home,
        strictHomeReads: true,
      })
      const runCat = (target: string) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', '/bin/cat', target], {
          encoding: 'utf8',
        })
      const expectDenied = (res: { status: number | null; stderr: string }) => {
        expect(res.status).not.toBe(0)
        expect(res.stderr).toMatch(/Operation not permitted/i)
      }

      expectDenied(runCat(secretDoc))
      expectDenied(runCat(chromeCookie))
      expectDenied(runCat(wsEnv))
      expectDenied(runCat(wsKey))
      expect(runCat(wsFile).stdout).toBe('WS_OK')
      expect(runCat(gitCfg).stdout).toContain('Test')

      const wsWrite = path.join(ws, 'written.txt')
      execFileSync(
        MACOS_SANDBOX_EXEC_PATH,
        ['-p', profile, '--', '/bin/sh', '-c', `printf wrote > "${wsWrite}"`],
        { encoding: 'utf8' }
      )
      expect(fs.readFileSync(wsWrite, 'utf8')).toBe('wrote')

      const realCwdRes = spawnSync(
        MACOS_SANDBOX_EXEC_PATH,
        [
          '-p',
          profile,
          '--',
          process.execPath,
          '-e',
          'process.stdout.write(require("fs").realpathSync(process.cwd()))',
        ],
        { cwd: ws, encoding: 'utf8' }
      )
      expect(realCwdRes.status).toBe(0)
      expect(realCwdRes.stdout).toBe(ws)
      // Sibling directory listing in ~/Documents MUST still be denied.
      expectDenied(
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', '/bin/ls', docs], {
          encoding: 'utf8',
        })
      )
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'supports monorepo subdir git, symlinked personal dirs, hardRoots inside ~/Documents, and scoped .env.example',
    () => {
      const home = makeTempDir('coca-seatbelt-edge-')
      const realDocs = makeTempDir('coca-seatbelt-realdocs-')
      const tmpBase = makeTempDir('coca-seatbelt-etmp-')
      const symDocs = path.join(home, 'Documents')
      fs.symlinkSync(realDocs, symDocs)

      const repoRoot = path.join(realDocs, 'std-repo')
      const pkgDir = path.join(repoRoot, 'packages', 'web')
      const hardDir = path.join(pkgDir, 'coca-data')
      fs.mkdirSync(hardDir, { recursive: true })
      execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' })
      fs.writeFileSync(path.join(repoRoot, 'root-note.txt'), 'ROOT_NOTE')
      fs.writeFileSync(path.join(realDocs, '.env.example'), 'DOC_ENV_EX')
      fs.writeFileSync(path.join(realDocs, 'other.txt'), 'OTHER_SECRET')
      fs.writeFileSync(path.join(pkgDir, 'ok.txt'), 'PKG_OK')
      fs.writeFileSync(path.join(pkgDir, '.env.example'), 'WS_ENV_EX')
      fs.writeFileSync(path.join(hardDir, 'secret.sqlite'), 'HARD_SECRET')

      const tmp = ensureSandboxTmpDir(pkgDir, tmpBase)
      const profile = buildMacosSeatbeltProfile({
        workspacePath: pkgDir,
        sandboxTmpDir: tmp,
        homeDir: home,
        hardProtectedRoots: [hardDir],
        strictHomeReads: true,
      })
      const run = (cmd: string, args: string[], cwd?: string) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', cmd, ...args], {
          cwd,
          encoding: 'utf8',
        })
      const expectDenied = (res: { status: number | null; stderr: string }) => {
        expect(res.status).not.toBe(0)
        expect(res.stderr).toMatch(/Operation not permitted/i)
      }

      expect(run('git', ['status', '--short'], pkgDir).status).toBe(0)
      expectDenied(run('/bin/ls', [symDocs]))
      expectDenied(run('/bin/ls', [path.join(repoRoot, 'packages')]))
      expectDenied(run('/bin/cat', [path.join(repoRoot, 'root-note.txt')]))
      expect(
        run('/bin/cat', [path.join(symDocs, 'std-repo', 'packages', 'web', 'ok.txt')]).stdout
      ).toBe('PKG_OK')
      expectDenied(run('/bin/cat', [path.join(symDocs, 'other.txt')]))
      expectDenied(run('/bin/cat', [path.join(hardDir, 'secret.sqlite')]))
      expectDenied(run('/bin/cat', [path.join(realDocs, '.env.example')]))
      expect(run('/bin/cat', [path.join(pkgDir, '.env.example')]).stdout).toBe('WS_ENV_EX')
    }
  )

  it.skipIf(process.platform !== 'darwin')(
    'supports git worktree subdirs inside ~/Documents and keeps top-level ~/Documents unlistable even when it is a git root',
    () => {
      const home = makeTempDir('coca-seatbelt-wt-')
      const tmpBase = makeTempDir('coca-seatbelt-wttmp-')
      const docs = path.join(home, 'Documents')
      const mainRepo = path.join(docs, 'main-repo')
      const wtDir = path.join(docs, 'wt-feature')
      const wtSub = path.join(wtDir, 'packages', 'app')
      fs.mkdirSync(mainRepo, { recursive: true })
      execFileSync('git', ['init'], { cwd: mainRepo, stdio: 'ignore' })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo })
      fs.mkdirSync(path.join(mainRepo, 'packages', 'app'), { recursive: true })
      fs.writeFileSync(path.join(mainRepo, 'packages', 'app', 'a.txt'), 'A')
      execFileSync('git', ['add', 'packages/app/a.txt'], { cwd: mainRepo })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'ignore' })
      execFileSync('git', ['worktree', 'add', '-b', 'feat', wtDir], {
        cwd: mainRepo,
        stdio: 'ignore',
      })
      const wtTmp = ensureSandboxTmpDir(wtSub, tmpBase)
      const wtProfile = buildMacosSeatbeltProfile({
        workspacePath: wtSub,
        sandboxTmpDir: wtTmp,
        homeDir: home,
        strictHomeReads: true,
      })
      const runWt = (cmd: string, args: string[], cwd?: string) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', wtProfile, '--', cmd, ...args], {
          cwd,
          encoding: 'utf8',
        })
      const expectDenied = (res: { status: number | null; stderr: string }) => {
        expect(res.status).not.toBe(0)
        expect(res.stderr).toMatch(/Operation not permitted/i)
      }
      expect(runWt('git', ['status', '--short'], wtSub).status).toBe(0)
      expectDenied(runWt('/bin/sh', ['-c', `printf x >> "${path.join(wtDir, '.git')}"`], wtSub))

      // Top-level ~/Documents initialized as a git root MUST remain unlistable.
      execFileSync('git', ['init'], { cwd: docs, stdio: 'ignore' })
      const topWs = path.join(docs, 'docs-sub')
      fs.mkdirSync(topWs, { recursive: true })
      fs.writeFileSync(path.join(docs, 'tax-return.pdf'), 'PRIVATE')
      const topTmp = ensureSandboxTmpDir(topWs, tmpBase)
      const topProfile = buildMacosSeatbeltProfile({
        workspacePath: topWs,
        sandboxTmpDir: topTmp,
        homeDir: home,
        strictHomeReads: true,
      })
      const lsDocs = spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', topProfile, '--', '/bin/ls', docs], {
        encoding: 'utf8',
      })
      expectDenied(lsDocs)
    }
  )
})
