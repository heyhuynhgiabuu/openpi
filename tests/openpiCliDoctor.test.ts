import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatUrlHost } from '../daemon/bind'
import { runDoctorCommand } from '../daemon/cli/doctorCommand'
import { runPathsCommand } from '../daemon/cli/pathsCommand'
import { parseDaemonCliArgsWithExplicit } from '../daemon/cliArgs'

const dirs: string[] = []
const REPO_ROOT = path.resolve(import.meta.dirname, '..')

function makeDir(prefix = 'openpi-cli-doc-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('openpi CLI doctor and shim safety', () => {
  it('formats URL hosts and defers local-attach-token socket validation until merge', () => {
    expect(formatUrlHost('::1')).toBe('[::1]')
    expect(formatUrlHost('127.0.0.1')).toBe('127.0.0.1')
    expect(
      parseDaemonCliArgsWithExplicit(['--local-attach-token'], { deferSocketCheck: true }).args
        .localAttachToken
    ).toBe(true)
  })

  it('doctor validates key material & broken symlinks, and paths honors CREDENTIALS_DIRECTORY', async () => {
    if (process.platform === 'win32') return
    const dir = makeDir()
    const brokenData = path.join(dir, 'broken-data')
    fs.symlinkSync(path.join(dir, 'nonexistent-target'), brokenData)
    const docOut: string[] = []
    expect(
      await runDoctorCommand(['--data-dir', brokenData, '--json'], {
        repoRoot: REPO_ROOT,
        env: { HOME: dir },
        nodeVersion: 'v22.19.0',
        stdout: (line) => docOut.push(line),
      })
    ).toBe(1)
    expect(
      (JSON.parse(docOut[0]) as { checks: Array<{ name: string; status: string }> }).checks.find(
        (c) => c.name === 'data_dir'
      )?.status
    ).toBe('fail')

    const credsDir = path.join(dir, 'creds')
    fs.mkdirSync(credsDir, { mode: 0o700 })
    const credKey = path.join(credsDir, 'openpi-master-key')
    fs.symlinkSync(path.join(dir, 'missing.key'), credKey)
    const okData = makeDir('openpi-doc-ok-')
    const pathsOut: string[] = []
    runPathsCommand(['--data-dir', okData, '--json'], {
      repoRoot: REPO_ROOT,
      env: { HOME: dir, CREDENTIALS_DIRECTORY: credsDir },
      stdout: (line) => pathsOut.push(line),
    })
    expect(JSON.parse(pathsOut[0]).keyFile).toBe(credKey)

    const credsOut: string[] = []
    expect(
      await runDoctorCommand(['--data-dir', okData, '--json'], {
        repoRoot: REPO_ROOT,
        env: { HOME: dir, CREDENTIALS_DIRECTORY: credsDir },
        nodeVersion: 'v22.19.0',
        stdout: (line) => credsOut.push(line),
      })
    ).toBe(1)
    expect(
      (JSON.parse(credsOut[0]) as { checks: Array<{ name: string; status: string }> }).checks.find(
        (c) => c.name === 'master_key'
      )?.status
    ).toBe('fail')

    // Empty 0600 file and invalid OPENPI_MASTER_KEY both fail doctor.
    fs.unlinkSync(credKey)
    const badKey = path.join(okData, 'empty.key')
    fs.writeFileSync(badKey, '', { mode: 0o600 })
    fs.chmodSync(badKey, 0o600)
    const badFileOut: string[] = []
    expect(
      await runDoctorCommand(['--data-dir', okData, '--json'], {
        repoRoot: REPO_ROOT,
        env: { HOME: dir, OPENPI_KEY_FILE: badKey },
        nodeVersion: 'v22.19.0',
        stdout: (line) => badFileOut.push(line),
      })
    ).toBe(1)
    const badEnvOut: string[] = []
    expect(
      await runDoctorCommand(['--data-dir', okData, '--json'], {
        repoRoot: REPO_ROOT,
        env: { HOME: dir, OPENPI_MASTER_KEY: 'not-a-valid-32-byte-key' },
        nodeVersion: 'v22.19.0',
        stdout: (line) => badEnvOut.push(line),
      })
    ).toBe(1)
    const fakeRepo = makeDir('openpi-doc-repo-')
    for (const rel of ['out/cli/index.js', 'out/daemon/index.js', 'out/renderer/index.html']) {
      const full = path.join(fakeRepo, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, '// stub\n')
    }
    const legacyData = path.join(dir, '.openpi-daemon')
    fs.mkdirSync(legacyData, { mode: 0o700 })
    const legacyPlist = path.join(dir, 'Library', 'LaunchAgents', 'com.openpi.daemon.plist')
    if (process.platform === 'darwin') {
      fs.mkdirSync(path.dirname(legacyPlist), { recursive: true })
      fs.writeFileSync(
        legacyPlist,
        `<plist><dict><string>--data-dir</string><string>${legacyData}</string></dict></plist>`
      )
    }
    const warnOut: string[] = []
    expect(
      await runDoctorCommand(['--data-dir', okData, '--json'], {
        repoRoot: fakeRepo,
        env: { HOME: dir },
        homeDir: dir,
        nodeVersion: 'v22.19.0',
        stdout: (line) => warnOut.push(line),
      })
    ).toBe(0)
    const warnChecks = (
      JSON.parse(warnOut[0]) as { checks: Array<{ name: string; status: string }> }
    ).checks
    expect(warnChecks.find((c) => c.name === 'legacy_data_dir')?.status).toBe('warn')
    if (process.platform === 'darwin') {
      expect(warnChecks.find((c) => c.name === 'legacy_service')?.status).toBe('warn')
    }
  })

  it('install-cli-shim installs coca, leaves legacy openpi untouched without --legacy-alias, and replaces symlinks safely', () => {
    if (process.platform === 'win32') return
    const binDir = makeDir('openpi-shim-')
    const targetFile = path.join(binDir, 'original-target')
    fs.writeFileSync(targetFile, 'do-not-clobber\n', { mode: 0o755 })
    const cocaShim = path.join(binDir, 'coca')
    const legacyShim = path.join(binDir, 'openpi')
    fs.symlinkSync(targetFile, legacyShim)
    const script = path.join(REPO_ROOT, 'scripts', 'install-cli-shim.mjs')
    const hasCliBundle = fs.existsSync(path.join(REPO_ROOT, 'out', 'cli', 'index.js'))

    // Without --legacy-alias, installs coca and leaves legacy openpi symlink untouched.
    // CI runs tests before `npm run build`, so pass --force only when out/cli/index.js is absent.
    const primaryArgs = hasCliBundle
      ? [script, '--bin-dir', binDir]
      : [script, '--bin-dir', binDir, '--force']
    const primaryOnly = spawnSync(process.execPath, primaryArgs, {
      encoding: 'utf8',
    })
    expect(primaryOnly.status).toBe(0)
    expect(fs.existsSync(cocaShim)).toBe(true)
    expect(fs.lstatSync(legacyShim).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('do-not-clobber\n')
    expect(primaryOnly.stdout).toContain('left untouched')

    // With --legacy-alias without --force, refuses overwrite.
    const denied = spawnSync(process.execPath, [script, '--bin-dir', binDir, '--legacy-alias'], {
      encoding: 'utf8',
    })
    expect(denied.status).toBe(1)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('do-not-clobber\n')

    // With --legacy-alias --force, atomically replaces both without touching symlink target.
    const forced = spawnSync(
      process.execPath,
      [script, '--bin-dir', binDir, '--legacy-alias', '--force'],
      { encoding: 'utf8' }
    )
    expect(forced.status).toBe(0)
    expect(fs.lstatSync(cocaShim).isSymbolicLink()).toBe(false)
    expect(fs.lstatSync(legacyShim).isSymbolicLink()).toBe(false)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('do-not-clobber\n')
  })
})
