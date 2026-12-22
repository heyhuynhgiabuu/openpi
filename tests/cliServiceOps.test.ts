import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { serviceFilePath, serviceLogPath, SYSTEMD_UNIT } from '../daemon/cli/serviceFiles'
import { LEGACY_LAUNCHD_LABEL, legacyServiceFilePath } from '../daemon/cli/serviceLegacy'
import { runLogsCommand } from '../daemon/cli/serviceLogs'
import { runServiceCommand } from '../daemon/cli/serviceOps'
import { resolveEffectiveServiceDataDir, runServicePreflight } from '../daemon/cli/servicePreflight'

const dirs: string[] = []

function makeDir(prefix = 'openpi-svcops-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writePrivate(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o600 })
  fs.chmodSync(filePath, 0o600)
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

describe('serviceOps', () => {
  it('fails closed on win32', () => {
    const errs: string[] = []
    expect(
      runServiceCommand(['status'], {
        repoRoot: makeFakeRepo(),
        platform: 'win32',
        stderr: (line) => errs.push(line),
      })
    ).toBe(1)
    expect(errs.join('\n')).toContain('macOS and Linux')
  })

  it.skipIf(process.platform === 'win32')(
    'validates preflight against empty env and rejects mismatched unit dataDir or invalid bind config',
    () => {
      const errs: string[] = []
      const repo = makeFakeRepo()
      const home = makeDir()
      const dataDir = makeDir()
      const otherDir = makeDir()
      const keyPath = path.join(dataDir, 'master.key')
      const shellKeyPath = path.join(dataDir, 'shell.key')
      writePrivate(keyPath, randomBytes(32).toString('hex'))
      writePrivate(shellKeyPath, randomBytes(32).toString('hex'))
      const cfgPath = path.join(dataDir, 'daemon.json')
      writePrivate(cfgPath, JSON.stringify({ keyFile: keyPath }))

      const calls: string[] = []
      const opts = {
        repoRoot: repo,
        homeDir: home,
        platform: 'linux' as const,
        // Valid shell OPENPI_KEY_FILE must not mask a broken daemon.json:keyFile.
        env: { HOME: home, OPENPI_KEY_FILE: shellKeyPath },
        runner: (cmd: string, args: readonly string[]) => {
          calls.push(`${cmd} ${args.join(' ')}`)
          if (args.includes('openpi-daemon.service')) {
            return { ok: false, stdout: 'inactive', stderr: '' }
          }
          return { ok: true, stdout: 'active', stderr: '' }
        },
        stdout: () => {},
        stderr: (line: string) => errs.push(line),
      }
      expect(runServiceCommand(['install', '--json', '--data-dir', dataDir], opts)).toBe(2)
      expect(runServiceCommand(['install', '--data-dir', dataDir], opts)).toBe(0)
      expect(calls).toContain(`systemctl --user enable ${SYSTEMD_UNIT}`)
      expect(calls).toContain(`systemctl --user restart ${SYSTEMD_UNIT}`)

      // Reject mismatched --data-dir or OPENPI_DATA_DIR, accept symlink aliases, check --bogus before dataDir.
      calls.length = 0
      errs.length = 0
      const aliasLink = path.join(makeDir(), 'data-alias')
      fs.symlinkSync(dataDir, aliasLink)
      expect(
        runServiceCommand(['restart', '--bogus'], {
          ...opts,
          env: { HOME: home, OPENPI_DATA_DIR: otherDir },
        })
      ).toBe(2)
      expect(runServiceCommand(['restart', '--data-dir', aliasLink], opts)).toBe(0)
      calls.length = 0
      expect(runServiceCommand(['restart', '--data-dir', otherDir], opts)).toBe(1)
      expect(
        runServiceCommand(['start'], { ...opts, env: { HOME: home, OPENPI_DATA_DIR: otherDir } })
      ).toBe(1)
      expect(calls).toEqual([])
      expect(errs.join('\n')).toContain('Installed service uses --data-dir')

      // Invalid bind config (0.0.0.0 without allowNonLoopback, >103-byte socketPath) fails preflight.
      for (const badCfg of [{ host: '0.0.0.0' }, { socketPath: `/tmp/${'s'.repeat(110)}.sock` }]) {
        writePrivate(cfgPath, JSON.stringify({ keyFile: keyPath, ...badCfg }))
        expect(
          runServicePreflight({ repoRoot: repo, dataDir, env: {}, platform: 'linux' }).ok
        ).toBe(false)
      }
      writePrivate(cfgPath, JSON.stringify({ keyFile: keyPath }))

      const statusOut: string[] = []
      expect(
        runServiceCommand(['status', '--json'], { ...opts, stdout: (l) => statusOut.push(l) })
      ).toBe(0)
      expect(JSON.parse(statusOut.at(-1) ?? '{}').logPath).toBe(serviceLogPath(dataDir))

      calls.length = 0
      errs.length = 0
      writePrivate(keyPath, 'not-a-valid-key')
      expect(runServiceCommand(['restart'], opts)).toBe(1)
      expect(calls).toEqual([])
      expect(errs.join('\n')).toContain('Preflight check failed')
      writePrivate(keyPath, randomBytes(32).toString('hex'))

      // Uninstall keeps unit file on activating or bus error, succeeds when confirmed inactive.
      const unitPath = serviceFilePath('linux', home)
      expect(unitPath).not.toBeNull()
      for (const state of ['activating', '']) {
        errs.length = 0
        expect(
          runServiceCommand(['uninstall'], {
            ...opts,
            runner: (_cmd, args) => {
              if (args.includes('is-active')) return { ok: false, stdout: state, stderr: 'bus err' }
              return { ok: false, stdout: '', stderr: 'systemctl failed' }
            },
          })
        ).toBe(1)
        expect(unitPath && fs.existsSync(unitPath)).toBe(true)
        expect(errs.join('\n')).toContain('keeping service file')
      }
      expect(
        runServiceCommand(['uninstall'], {
          ...opts,
          runner: (_cmd, args) =>
            args.includes('is-active')
              ? { ok: false, stdout: 'inactive', stderr: '' }
              : { ok: false, stdout: '', stderr: 'disable failed' },
        })
      ).toBe(0)
      expect(unitPath && fs.existsSync(unitPath)).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'checks launchd PID on restart --if-running, keeps plist on failed unload, and blocks symlink logs',
    () => {
      const repo = makeFakeRepo()
      const home = makeDir()
      const dataDir = makeDir()
      const keyPath = path.join(dataDir, 'master.key')
      writePrivate(keyPath, randomBytes(32).toString('hex'))
      writePrivate(path.join(dataDir, 'daemon.json'), JSON.stringify({ keyFile: keyPath }))
      const darwinOut: string[] = []
      const darwinOpts = {
        repoRoot: repo,
        homeDir: home,
        platform: 'darwin' as const,
        uid: 501,
        env: { HOME: home },
        // Loaded job without PID field must NOT be treated as running for restart --if-running.
        runner: (_cmd: string, args: readonly string[]) =>
          args.includes('com.openpi.daemon')
            ? { ok: false, stdout: '', stderr: '' }
            : { ok: true, stdout: '"Label" = "com.coca.daemon";', stderr: '' },
        stdout: (line: string) => darwinOut.push(line),
        stderr: () => {},
      }
      expect(runServiceCommand(['install', '--data-dir', dataDir], darwinOpts)).toBe(0)
      expect(runServiceCommand(['status', '--data-dir', dataDir, '--json'], darwinOpts)).toBe(0)
      expect(JSON.parse(darwinOut.at(-1) ?? '{}').state).toBe('loaded')
      expect(
        runServiceCommand(['restart', '--if-running', '--data-dir', dataDir], darwinOpts)
      ).toBe(2)
      expect(
        runServiceCommand(['restart', '--if-running', '--data-dir', dataDir], {
          ...darwinOpts,
          repoRoot: makeDir(),
        })
      ).toBe(2)

      const plistPath = serviceFilePath('darwin', home)
      expect(
        runServiceCommand(['uninstall'], {
          ...darwinOpts,
          runner: (_cmd, args) =>
            args.includes('bootout') || args.includes('unload')
              ? { ok: false, stdout: '', stderr: 'unload denied' }
              : { ok: true, stdout: '"PID" = 123;', stderr: '' },
        })
      ).toBe(1)
      expect(plistPath && fs.existsSync(plistPath)).toBe(true)

      const symLog = path.join(makeDir(), 'sym-dir')
      fs.mkdirSync(symLog, { recursive: true })
      fs.symlinkSync(keyPath, serviceLogPath(symLog))
      let tailCalled = false
      expect(
        runLogsCommand(['-f', '--data-dir', symLog], {
          env: {},
          platform: 'darwin',
          tailFn: () => {
            tailCalled = true
            return 0
          },
          stderr: () => {},
        })
      ).toBe(1)
      expect(tailCalled).toBe(false)

      fs.appendFileSync(serviceLogPath(dataDir), 'hello log\n')
      const logOut: string[] = []
      expect(
        runLogsCommand(['-n', '5'], {
          env: { HOME: home },
          homeDir: home,
          platform: 'darwin',
          stdout: (line) => logOut.push(line),
        })
      ).toBe(0)
      expect(logOut.join('')).toBe('hello log\n')

      // `openpi start` rotates an oversized log only when the service and lock are stopped.
      const svcLog = serviceLogPath(dataDir)
      fs.truncateSync(svcLog, 10 * 1024 * 1024 + 1)
      expect(
        runServiceCommand(['start'], {
          ...darwinOpts,
          runner: (_cmd, args) =>
            args.includes('list')
              ? { ok: true, stdout: '"PID" = 12345;', stderr: '' }
              : { ok: true, stdout: '', stderr: '' },
        })
      ).toBe(0)
      expect(fs.statSync(svcLog).size).toBe(10 * 1024 * 1024 + 1)
      expect(fs.existsSync(`${svcLog}.1`)).toBe(false)

      expect(
        runServiceCommand(['start'], {
          ...darwinOpts,
          runner: (_cmd, args) =>
            args.includes('list')
              ? { ok: false, stdout: '', stderr: '' }
              : { ok: true, stdout: '', stderr: '' },
        })
      ).toBe(0)
      expect(fs.statSync(svcLog).size).toBe(0)
      expect(fs.statSync(`${svcLog}.1`).size).toBe(10 * 1024 * 1024 + 1)

      // On Linux, transitional states or bus errors (empty stdout) must not rename-rotate.
      const linuxHome = makeDir('openpi-linux-home-')
      const linuxData = makeDir('openpi-linux-data-')
      const linuxLog = serviceLogPath(linuxData)
      writePrivate(path.join(linuxData, 'daemon.json'), JSON.stringify({ keyFile: keyPath }))
      let isActiveOut = 'activating'
      const linuxOpts = {
        ...darwinOpts,
        homeDir: linuxHome,
        env: { HOME: linuxHome },
        platform: 'linux' as const,
        runner: (_cmd: string, args: readonly string[]) =>
          args.includes('is-active')
            ? { ok: false, stdout: isActiveOut, stderr: isActiveOut === '' ? 'bus error' : '' }
            : { ok: true, stdout: '', stderr: '' },
      }
      expect(runServiceCommand(['install', '--data-dir', linuxData], linuxOpts)).toBe(0)
      fs.truncateSync(linuxLog, 10 * 1024 * 1024 + 1)
      for (const state of ['activating', '']) {
        isActiveOut = state
        expect(runServiceCommand(['start', '--data-dir', linuxData], linuxOpts)).toBe(0)
        expect(fs.statSync(linuxLog).size).toBe(10 * 1024 * 1024 + 1)
        expect(fs.existsSync(`${linuxLog}.1`)).toBe(false)
      }
      isActiveOut = 'inactive'
      expect(runServiceCommand(['start', '--data-dir', linuxData], linuxOpts)).toBe(0)
      expect(fs.statSync(linuxLog).size).toBe(0)
      expect(fs.statSync(`${linuxLog}.1`).size).toBe(10 * 1024 * 1024 + 1)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'guards service install on legacy unit, supports uninstall --legacy, and falls back for effective dataDir',
    () => {
      const repo = makeFakeRepo()
      const otherRepo = makeFakeRepo()
      const home = makeDir('openpi-leg-home-')
      const legacyData = makeDir('openpi-leg-data-')
      const keyPath = path.join(legacyData, 'master.key')
      writePrivate(keyPath, randomBytes(32).toString('hex'))
      writePrivate(path.join(legacyData, 'daemon.json'), JSON.stringify({ keyFile: keyPath }))
      const legacyPath = legacyServiceFilePath('darwin', home)
      expect(legacyPath).not.toBeNull()
      if (!legacyPath) return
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

      // resolveEffectiveServiceDataDir falls back to legacy unit when Coca unit is absent.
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

      // dry-run renders Coca unit and warns on stderr.
      expect(runServiceCommand(['install', '--dry-run', '--data-dir', legacyData], opts)).toBe(0)
      expect(errs.join('\n')).toContain('Warning: Legacy OpenPi service')
      expect(outs.join('\n')).toContain('com.coca.daemon')

      // real install fails closed without writing com.coca.daemon.plist.
      errs.length = 0
      expect(runServiceCommand(['install', '--data-dir', legacyData], opts)).toBe(1)
      expect(errs.join('\n')).toContain('coca service uninstall --legacy')
      const cocaPath = serviceFilePath('darwin', home)
      expect(cocaPath && fs.existsSync(cocaPath)).toBe(false)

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
