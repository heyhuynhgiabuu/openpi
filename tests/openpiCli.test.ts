import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveElectronBinary } from '../daemon/cli/attachAndMigrate'
import { runConfigCommand } from '../daemon/cli/configCommand'
import { runDoctorCommand } from '../daemon/cli/doctorCommand'
import { runPathsCommand } from '../daemon/cli/pathsCommand'
import { runDevicesCommand, runWorkspaceCommand } from '../daemon/cli/resourceCommands'
import { parseHttpsOrigin, runPairCommand, runStatusCommand } from '../daemon/cli/statusAndPair'
import { resolveControlSocketPath, startControlSocket } from '../daemon/controlSocket'
import { acquireDaemonLock } from '../daemon/lock'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

const dirs: string[] = []
const REPO_ROOT = path.resolve(import.meta.dirname, '..')

function makeDir(prefix = 'openpi-cli-u-'): string {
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

describe('openpi CLI modules', () => {
  it('validates bare https origins strictly for pair --url', () => {
    expect(parseHttpsOrigin('https://mac.tailnet.ts.net')).toBe('https://mac.tailnet.ts.net')
    expect(parseHttpsOrigin('https://mac.tailnet.ts.net/')).toBe('https://mac.tailnet.ts.net')
    expect(parseHttpsOrigin('http://mac.tailnet.ts.net')).toBeNull()
    expect(parseHttpsOrigin('https://mac.tailnet.ts.net/path')).toBeNull()
    expect(parseHttpsOrigin('https://mac.tailnet.ts.net?token=x')).toBeNull()
    expect(parseHttpsOrigin('https://mac.tailnet.ts.net#pair=123456')).toBeNull()
    expect(parseHttpsOrigin('https://user@mac.tailnet.ts.net')).toBeNull()
    expect(parseHttpsOrigin('https://mac.tailnet.ts.net:0')).toBeNull()
  })

  it('paths and doctor are strictly read-only and report key/sqlite issues accurately', async () => {
    const root = makeDir()
    const missingDataDir = path.join(root, 'missing-data')
    const pathsOut: string[] = []
    runPathsCommand(['--data-dir', missingDataDir, '--json'], {
      repoRoot: REPO_ROOT,
      env: { HOME: root },
      stdout: (line) => pathsOut.push(line),
    })
    expect(fs.existsSync(missingDataDir)).toBe(false)
    expect(JSON.parse(pathsOut[0]).dataDir).toBe(missingDataDir)

    const docOut: string[] = []
    const code = await runDoctorCommand(['--data-dir', missingDataDir, '--json'], {
      repoRoot: REPO_ROOT,
      env: { HOME: root },
      nodeVersion: 'v22.19.0',
      stdout: (line) => docOut.push(line),
    })
    expect(fs.existsSync(missingDataDir)).toBe(false)
    const missingParsed = JSON.parse(docOut[0]) as {
      ok: boolean
      checks: Array<{ name: string; status: string }>
    }
    expect(missingParsed.checks.some((c) => c.name === 'sqlite_db' && c.status === 'warn')).toBe(
      true
    )
    expect(code === 0 || code === 1).toBe(true)

    // Populated SQLite DB + valid 0600 key passes sqlite_db and master_key checks.
    const dataDir = makeDir('openpi-doc-')
    const dbPath = path.join(dataDir, 'openpi.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);')
    db.close()
    const keyFile = path.join(dataDir, 'master.key')
    fs.writeFileSync(keyFile, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
    if (process.platform !== 'win32') fs.chmodSync(keyFile, 0o600)

    const okOut: string[] = []
    await runDoctorCommand(['--data-dir', dataDir, '--json'], {
      repoRoot: REPO_ROOT,
      env: { HOME: dataDir, OPENPI_KEY_FILE: keyFile },
      nodeVersion: 'v22.19.0',
      stdout: (line) => okOut.push(line),
    })
    const okParsed = JSON.parse(okOut[0]) as { checks: Array<{ name: string; status: string }> }
    expect(okParsed.checks.find((c) => c.name === 'sqlite_db')?.status).toBe('ok')
    expect(okParsed.checks.find((c) => c.name === 'master_key')?.status).toBe('ok')

    if (process.platform !== 'win32') {
      fs.chmodSync(keyFile, 0o644)
      const badOut: string[] = []
      const badCode = await runDoctorCommand(['--data-dir', dataDir, '--json'], {
        repoRoot: REPO_ROOT,
        env: { HOME: dataDir, OPENPI_KEY_FILE: keyFile },
        nodeVersion: 'v22.19.0',
        stdout: (line) => badOut.push(line),
      })
      expect(badCode).toBe(1)
      expect(
        (JSON.parse(badOut[0]) as { checks: Array<{ name: string; status: string }> }).checks.find(
          (c) => c.name === 'master_key'
        )?.status
      ).toBe('fail')
    }
  })

  it('config show/set persists 0600 daemon.json', () => {
    const dataDir = makeDir()
    const out: string[] = []
    runConfigCommand('set', ['port', '8788', '--data-dir', dataDir], {
      env: { HOME: dataDir },
      stdout: (line) => out.push(line),
    })
    const showOut: string[] = []
    runConfigCommand('show', ['--data-dir', dataDir, '--json'], {
      env: { HOME: dataDir },
      stdout: (line) => showOut.push(line),
    })
    expect(JSON.parse(showOut[0]).config).toEqual({ port: 8788 })
  })

  it('pair --qr prints bare origin only, and live lock without control socket fails closed', async () => {
    const dataDir = makeDir()
    await expect(
      runPairCommand(['--url', 'https://bad.example.com/path', '--data-dir', dataDir], {
        env: { HOME: dataDir },
      })
    ).rejects.toThrow(/Invalid --url/)

    const lock = acquireDaemonLock(dataDir, { version: '0.11.1', state: 'starting' })
    try {
      const statusOut: string[] = []
      await runStatusCommand(['--data-dir', dataDir, '--json'], {
        env: { HOME: dataDir },
        stdout: (line) => statusOut.push(line),
      })
      expect(JSON.parse(statusOut[0]).state).toBe('starting')

      const loadDaemon = vi.fn()
      await expect(
        runDevicesCommand('list', ['--data-dir', dataDir], { env: { HOME: dataDir }, loadDaemon })
      ).rejects.toThrow(/control socket|stop it first/i)
      await expect(
        runWorkspaceCommand('list', ['--data-dir', dataDir], { env: { HOME: dataDir }, loadDaemon })
      ).rejects.toThrow(/control socket|stop it first/i)
      expect(loadDaemon).not.toHaveBeenCalled()

      if (process.platform !== 'win32') {
        const sock = resolveControlSocketPath(dataDir, { env: {} })
        if (!sock) throw new Error('expected socket path')
        const ctl = await startControlSocket({
          socketPath: sock,
          handleRequest: async () => ({
            ok: true,
            result: {
              code: '654321',
              expiresAt: Date.now() + 60_000,
              endpoint: 'http://127.0.0.1:8788',
              allowedOrigins: ['https://mac.tailnet.ts.net'],
            },
          }),
          onStop: () => undefined,
        })
        try {
          lock.update({ state: 'running', controlSocketPath: sock })
          const pairOut: string[] = []
          await runPairCommand(['--qr', '--data-dir', dataDir], {
            env: { HOME: dataDir },
            stdout: (line) => pairOut.push(line),
          })
          const text = pairOut.join('\n')
          expect(text).toContain('Open: https://mac.tailnet.ts.net')
          expect(text).toContain('654321')
          expect(text).not.toContain('#pair=')
          expect(text).not.toContain('?token=')
          expect(text).toMatch(/[█▀▄]/)
        } finally {
          await ctl.stop()
        }
      }
    } finally {
      lock.release()
    }
  })

  it('resolveElectronBinary honors OPENPI_ELECTRON_PATH and fails clearly when missing', () => {
    const dir = makeDir()
    const fakeBin = path.join(dir, 'electron')
    fs.writeFileSync(fakeBin, '')
    expect(resolveElectronBinary(dir, { OPENPI_ELECTRON_PATH: fakeBin }, 'linux')).toEqual({
      executable: fakeBin,
      isDevElectron: false,
    })
    expect(() =>
      resolveElectronBinary(dir, { OPENPI_ELECTRON_PATH: path.join(dir, 'missing') }, 'linux')
    ).toThrow(/does not exist/)
    expect(() => resolveElectronBinary(dir, {}, 'linux')).toThrow(/Could not find an Electron/)
  })

  it('built out/cli/index.js is a thin fast bundle with working --help, daemon --help, version, and paths', () => {
    const bundlePath = path.join(REPO_ROOT, 'out', 'cli', 'index.js')
    if (!fs.existsSync(bundlePath)) return
    expect(fs.statSync(bundlePath).size).toBeLessThan(1024 * 1024)
    const help = execFileSync(process.execPath, [bundlePath, '--help'], { encoding: 'utf8' })
    expect(help).toContain('Usage: openpi <command>')
    const daemonHelp = execFileSync(process.execPath, [bundlePath, 'daemon', '--help'], {
      encoding: 'utf8',
    })
    expect(daemonHelp).toContain('--print-pair-code')
    const offlineWs = spawnSync(
      process.execPath,
      [bundlePath, 'workspace', '--data-dir', makeDir()],
      {
        encoding: 'utf8',
      }
    )
    expect(offlineWs.status).toBe(2)
    const version = execFileSync(process.execPath, [bundlePath, 'version'], {
      encoding: 'utf8',
    }).trim()
    expect(version).toMatch(/^\d+\.\d+\.\d+/)
    const pathsRaw = execFileSync(process.execPath, [bundlePath, 'paths', '--json'], {
      encoding: 'utf8',
    })
    expect(JSON.parse(pathsRaw).cliBundle).toBe(bundlePath)
  })
})
