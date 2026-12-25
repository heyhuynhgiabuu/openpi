import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LAUNCHD_LABEL,
  parseServiceDataDir,
  parseServiceWorkingDir,
  renderLaunchdPlist,
  renderSystemdUnit,
  sanitizeServicePathEnv,
  serviceFilePath,
  serviceLogPath,
  serviceMatchesRepo,
  SYSTEMD_UNIT,
} from '../daemon/cli/serviceFiles'
import { installServiceFiles, removeServiceFile } from '../daemon/cli/serviceInstall'
import { parseServiceLogsArgs, readLastLogLines } from '../daemon/cli/serviceLogs'

const dirs: string[] = []

function makeDir(prefix = 'openpi-svc-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makeFakeRepo(): string {
  const repo = makeDir('openpi-repo-')
  for (const name of ['cli', 'daemon']) {
    fs.mkdirSync(path.join(repo, 'out', name), { recursive: true })
    fs.writeFileSync(path.join(repo, 'out', name, 'index.js'), `// ${name}\n`)
  }
  return repo
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('serviceFiles', () => {
  it.skipIf(process.platform === 'win32')(
    'renders minimal launchd plist and systemd unit with --data-dir only and private umask',
    () => {
      const spec = {
        repoRoot: "/tmp/open pi & repo's 100%",
        dataDir: '/tmp/data$dir',
        nodePath: '/usr/local/bin/node',
        pathEnv: '/opt/bin:relative:/usr/bin:/opt/bin',
      }
      const plist = renderLaunchdPlist(spec)
      expect(plist).toContain(`<string>${LAUNCHD_LABEL}</string>`)
      expect(plist).toContain('<key>SuccessfulExit</key>\n\t\t<false/>')
      expect(plist).toContain('<key>AbandonProcessGroup</key>\n\t<true/>')
      expect(plist).toContain('<key>Umask</key>\n\t<integer>63</integer>')
      expect(plist).toContain('<string>--data-dir</string>')
      expect(plist).toContain('&amp; repo&apos;s 100%')
      expect(plist).toContain(
        '<key>PATH</key>\n\t\t<string>/usr/local/bin:/opt/bin:/usr/bin</string>'
      )
      expect(plist).not.toContain('COCA_KEY_FILE')
      expect(plist).not.toContain('COCA_MASTER_KEY')
      expect(plist).not.toContain('OPENPI_KEY_FILE')
      expect(plist).not.toContain('OPENPI_MASTER_KEY')
      expect(parseServiceDataDir('darwin', plist)).toBe(spec.dataDir)
      expect(serviceMatchesRepo('darwin', plist, spec.repoRoot)).toBe(true)

      const unit = renderSystemdUnit(spec)
      expect(unit).toContain('KillMode=process')
      expect(unit).toContain('Restart=on-failure')
      expect(unit).toContain('UMask=0077')
      expect(unit).toContain('Environment="PATH=/usr/local/bin:/opt/bin:/usr/bin"')
      expect(unit).toContain("WorkingDirectory=/tmp/open pi & repo's 100%%")
      expect(unit).toContain('daemon --data-dir "/tmp/data$$dir"')
      expect(unit).not.toContain('COCA_KEY_FILE')
      expect(unit).not.toContain('COCA_MASTER_KEY')
      expect(unit).not.toContain('OPENPI_MASTER_KEY')
      expect(parseServiceWorkingDir('linux', unit)).toBe(spec.repoRoot)
      expect(parseServiceDataDir('linux', unit)).toBe(spec.dataDir)
      expect(serviceMatchesRepo('linux', unit, spec.repoRoot)).toBe(true)
      expect(serviceFilePath('darwin', '/Users/test')).toBe(
        `/Users/test/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`
      )
      expect(serviceFilePath('linux', '/home/test')).toBe(
        `/home/test/.config/systemd/user/${SYSTEMD_UNIT}`
      )
      expect(serviceFilePath('win32', 'C:\\Users\\test')).toBeNull()
    }
  )

  it('rejects control characters and sanitizes PATH', () => {
    expect(() =>
      renderLaunchdPlist({
        repoRoot: '/tmp/repo\nBAD',
        dataDir: '/tmp/data',
        nodePath: '/usr/bin/node',
        pathEnv: '/usr/bin',
      })
    ).toThrow(/control character/)
    expect(sanitizeServicePathEnv('relative:/bad\npath')).toBe('/usr/local/bin:/usr/bin:/bin')
    expect(sanitizeServicePathEnv('/usr/bin:/opt/bin', '/custom/node/bin/node')).toBe(
      '/custom/node/bin:/usr/bin:/opt/bin'
    )
  })

  it('installs private 0700 dataDir, 0600 log file, replaces symlink unit, and refuses symlink log', () => {
    const home = makeDir()
    const repo = makeFakeRepo()
    const dataDir = path.join(makeDir(), 'data')
    const spec = { repoRoot: repo, dataDir, nodePath: '/usr/bin/node', pathEnv: '/usr/bin' }
    const dry = installServiceFiles({ platform: 'linux', homeDir: home, dryRun: true, spec })
    expect(fs.existsSync(dry.filePath)).toBe(false)
    expect(fs.existsSync(dry.logPath)).toBe(false)

    const unitPath = serviceFilePath('linux', home)
    expect(unitPath).not.toBeNull()
    const targetFile = path.join(makeDir(), 'outside.unit')
    if (process.platform !== 'win32' && unitPath) {
      fs.writeFileSync(targetFile, 'KEEP')
      fs.mkdirSync(path.dirname(unitPath), { recursive: true })
      fs.symlinkSync(targetFile, unitPath)
    }

    const installed = installServiceFiles({ platform: 'linux', homeDir: home, spec })
    expect(fs.lstatSync(installed.filePath).isSymbolicLink()).toBe(false)
    if (process.platform !== 'win32') {
      expect(fs.readFileSync(targetFile, 'utf8')).toBe('KEEP')
      expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700)
      expect(fs.statSync(installed.logPath).mode & 0o777).toBe(0o600)
    }

    expect(removeServiceFile('linux', home).removed).toBe(true)
    expect(removeServiceFile('linux', home).removed).toBe(false)

    if (process.platform !== 'win32') {
      const symDataDir = makeDir()
      const realSecret = path.join(makeDir(), 'secret')
      fs.writeFileSync(realSecret, 'x')
      fs.symlinkSync(realSecret, serviceLogPath(symDataDir))
      expect(() =>
        installServiceFiles({
          platform: 'linux',
          homeDir: home,
          spec: {
            repoRoot: repo,
            dataDir: symDataDir,
            nodePath: '/usr/bin/node',
            pathEnv: '/usr/bin',
          },
        })
      ).toThrow(/symlink/)
    }
  })

  it('parses logs args and reads bounded trailing lines', () => {
    expect(parseServiceLogsArgs(['-f', '-n', '25'])).toEqual({
      ok: true,
      follow: true,
      lines: 25,
    })
    expect(parseServiceLogsArgs(['--lines=0']).ok).toBe(false)
    expect(parseServiceLogsArgs(['--bogus']).ok).toBe(false)

    const logFile = path.join(makeDir(), 'daemon.log')
    fs.writeFileSync(logFile, 'l1\nl2\nl3\nl4\nl5\n')
    expect(readLastLogLines(logFile, 2)).toBe('l4\nl5\n')
    expect(readLastLogLines(logFile, 10, 6)).toBe('l5\n')
  })
})
