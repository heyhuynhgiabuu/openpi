import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { serviceFilePath, serviceLogPath } from '../daemon/cli/serviceFiles'
import { LEGACY_LAUNCHD_LABEL, legacyServiceFilePath } from '../daemon/cli/serviceLegacy'
import { runServiceCommand } from '../daemon/cli/serviceOps'
import { resolveEffectiveServiceDataDir } from '../daemon/cli/servicePreflight'
import { defaultDataDir } from '../daemon/hostConfig'

const dirs: string[] = []

function makeDir(prefix = 'coca-svcleg-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writePrivate(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o600 })
  fs.chmodSync(filePath, 0o600)
}

function makeFakeRepo(): string {
  const repo = makeDir('coca-repo-')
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

describe('legacy service cutover and scoping', () => {
  it.skipIf(process.platform === 'win32')(
    'guards install on legacy unit, scopes service status strictly to Coca, and supports uninstall --legacy',
    () => {
      const repo = makeFakeRepo()
      const otherRepo = makeFakeRepo()
      const home = makeDir('coca-leg-home-')
      const legacyData = makeDir('coca-leg-data-')
      const keyPath = path.join(legacyData, 'master.key')
      writePrivate(keyPath, randomBytes(32).toString('hex'))
      writePrivate(path.join(legacyData, 'daemon.json'), JSON.stringify({ keyFile: keyPath }))
      const legacyPath = legacyServiceFilePath('darwin', home)
      const cocaPath = serviceFilePath('darwin', home)
      expect(legacyPath).not.toBeNull()
      expect(cocaPath).not.toBeNull()
      if (!legacyPath || !cocaPath) return

      fs.mkdirSync(path.dirname(legacyPath), { recursive: true })
      fs.writeFileSync(
        legacyPath,
        [
          '<plist><dict>',
          `<key>Label</key><string>${LEGACY_LAUNCHD_LABEL}</string>`,
          `<string>--data-dir</string><string>${legacyData}</string>`,
          `<key>WorkingDirectory</key><string>${repo}</string>`,
          '</dict></plist>',
        ].join('\n')
      )

      // resolveEffectiveServiceDataDir falls back to legacy only when Coca unit is absent.
      expect(
        resolveEffectiveServiceDataDir({ env: { HOME: home }, platform: 'darwin', homeDir: home })
      ).toBe(path.resolve(legacyData))

      const errs: string[] = []
      const outs: string[] = []
      const calls: string[] = []
      const opts = {
        repoRoot: repo,
        homeDir: home,
        platform: 'darwin' as const,
        uid: 501,
        env: { HOME: home },
        runner: (cmd: string, args: readonly string[]) => {
          calls.push(`${cmd} ${args.join(' ')}`)
          return { ok: true, stdout: '"PID" = 999;', stderr: '' }
        },
        stdout: (line: string) => outs.push(line),
        stderr: (line: string) => errs.push(line),
      }

      // service status stays strictly scoped to Coca default dataDir even when legacy exists.
      expect(runServiceCommand(['status', '--json'], opts)).toBe(0)
      const absentStatus = JSON.parse(outs.at(-1) ?? '{}') as {
        installed: boolean
        logPath: string
      }
      const expectedCocaLog = serviceLogPath(
        defaultDataDir({ platform: 'darwin', env: { HOME: home }, homeDir: home })
      )
      expect(absentStatus.installed).toBe(false)
      expect(absentStatus.logPath).toBe(expectedCocaLog)

      // Present Coca unit lacking --data-dir must NOT fall back to legacy unit's dataDir.
      fs.writeFileSync(
        cocaPath,
        '<plist><dict><key>Label</key><string>com.coca.daemon</string></dict></plist>'
      )
      expect(
        resolveEffectiveServiceDataDir({ env: { HOME: home }, platform: 'darwin', homeDir: home })
      ).toBe(defaultDataDir({ platform: 'darwin', env: { HOME: home }, homeDir: home }))
      outs.length = 0
      expect(runServiceCommand(['status', '--json'], opts)).toBe(0)
      const bareCocaStatus = JSON.parse(outs.at(-1) ?? '{}') as { logPath: string }
      expect(bareCocaStatus.logPath).toBe(expectedCocaLog)
      fs.unlinkSync(cocaPath)

      // dry-run renders Coca unit and warns on stderr.
      outs.length = 0
      errs.length = 0
      expect(runServiceCommand(['install', '--dry-run', '--data-dir', legacyData], opts)).toBe(0)
      expect(errs.join('\n')).toContain('Warning: Legacy OpenPi service')
      expect(outs.join('\n')).toContain('com.coca.daemon')

      // real install fails closed without writing com.coca.daemon.plist.
      errs.length = 0
      expect(runServiceCommand(['install', '--data-dir', legacyData], opts)).toBe(1)
      expect(errs.join('\n')).toContain('coca service uninstall --legacy')
      expect(fs.existsSync(cocaPath)).toBe(false)

      // uninstall --legacy refuses when WorkingDirectory points at another checkout.
      errs.length = 0
      expect(runServiceCommand(['uninstall', '--legacy'], { ...opts, repoRoot: otherRepo })).toBe(1)
      expect(errs.join('\n')).toContain('different checkout')
      expect(fs.existsSync(legacyPath)).toBe(true)

      // uninstall --legacy succeeds for matching repo and leaves dataDir untouched.
      errs.length = 0
      outs.length = 0
      expect(runServiceCommand(['uninstall', '--legacy'], opts)).toBe(0)
      expect(calls).toContain(`launchctl bootout gui/501/${LEGACY_LAUNCHD_LABEL}`)
      expect(fs.existsSync(legacyPath)).toBe(false)
      expect(fs.existsSync(legacyData)).toBe(true)
    }
  )
})
