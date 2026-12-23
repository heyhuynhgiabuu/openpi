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
    expect(omitted).not.toContain('Library/Keychains')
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
    const personalDenyIdx = profile.indexOf('Library/Safari')
    const wsAllowIdx = profile.indexOf(`(allow file-read* (subpath "${ws}")`)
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

      expect(runCat(secretDoc).status).not.toBe(0)
      expect(runCat(chromeCookie).status).not.toBe(0)
      expect(runCat(wsEnv).status).not.toBe(0)
      expect(runCat(wsKey).status).not.toBe(0)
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
      expect(
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', '/bin/ls', docs], {
          encoding: 'utf8',
        }).status
      ).not.toBe(0)
    }
  )
})
