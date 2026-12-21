import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatUrlHost } from '../daemon/bind'
import { runAttachCommand, runMigrateKeyCommand } from '../daemon/cli/attachAndMigrate'
import { runDoctorCommand } from '../daemon/cli/doctorCommand'
import { runPathsCommand } from '../daemon/cli/pathsCommand'
import { parseDaemonCliArgsWithExplicit } from '../daemon/cliArgs'
import { acquireDaemonLock } from '../daemon/lock'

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

describe('openpi CLI doctor, attach, migrate-key, and shim safety', () => {
  it('passes --user-data-dir=<abs> on migrate-key for both --data-dir and OPENPI_DATA_DIR', async () => {
    const dir = makeDir()
    const keyFile = path.join(dir, 'master.key')
    const dataDir = path.join(dir, 'custom-data')
    const fakeBin = path.join(dir, 'electron')
    fs.writeFileSync(keyFile, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
    fs.writeFileSync(fakeBin, '')

    const calls: string[][] = []
    const fakeSpawn = ((_cmd: string, args: readonly string[]) => {
      calls.push([...args])
      const emitter = new EventEmitter()
      queueMicrotask(() => emitter.emit('exit', 0))
      return emitter
    }) as unknown as typeof import('node:child_process').spawn

    await runMigrateKeyCommand([keyFile, '--data-dir', dataDir], {
      repoRoot: dir,
      env: { OPENPI_ELECTRON_PATH: fakeBin },
      platform: 'linux',
      spawnFn: fakeSpawn,
    })
    await runMigrateKeyCommand([keyFile], {
      repoRoot: dir,
      env: { OPENPI_ELECTRON_PATH: fakeBin, OPENPI_DATA_DIR: dataDir },
      platform: 'linux',
      spawnFn: fakeSpawn,
    })
    expect(calls).toEqual([
      ['--migrate-credentials-to-key-file', keyFile, `--user-data-dir=${path.resolve(dataDir)}`],
      ['--migrate-credentials-to-key-file', keyFile, `--user-data-dir=${path.resolve(dataDir)}`],
    ])
    expect(formatUrlHost('::1')).toBe('[::1]')
    expect(formatUrlHost('127.0.0.1')).toBe('127.0.0.1')
    expect(
      parseDaemonCliArgsWithExplicit(['--local-attach-token'], { deferSocketCheck: true }).args
        .localAttachToken
    ).toBe(true)
  })

  it('attach passes <dataDir>/local-attach.token for external inferred sockets and rejects spawn errors', async () => {
    const dataDir = makeDir()
    const externalSock = path.join(makeDir('openpi-ext-'), 'daemon.sock')
    const tokenPath = path.join(dataDir, 'local-attach.token')
    const fakeBin = path.join(dataDir, 'electron')
    fs.writeFileSync(tokenPath, 'tok\n', { mode: 0o600 })
    fs.writeFileSync(fakeBin, '')
    const lock = acquireDaemonLock(dataDir, {
      version: '0.11.1',
      state: 'running',
      socketPath: externalSock,
    })
    try {
      const captured: string[][] = []
      const okOut: string[] = []
      await runAttachCommand(['--data-dir', dataDir], {
        repoRoot: dataDir,
        env: { OPENPI_ELECTRON_PATH: fakeBin },
        platform: 'linux',
        stdout: (line) => okOut.push(line),
        spawnFn: ((_cmd: string, args: readonly string[]) => {
          captured.push([...args])
          const child = Object.assign(new EventEmitter(), { unref: () => undefined })
          queueMicrotask(() => child.emit('spawn'))
          return child
        }) as unknown as typeof import('node:child_process').spawn,
      })
      expect(captured[0]).toEqual([
        '--attach',
        `unix://${externalSock}`,
        '--attach-token-file',
        tokenPath,
      ])
      expect(okOut[0]).toContain('attach_launched')

      const errOut: string[] = []
      await expect(
        runAttachCommand(['--data-dir', dataDir], {
          repoRoot: dataDir,
          env: { OPENPI_ELECTRON_PATH: fakeBin },
          platform: 'linux',
          stdout: (line) => errOut.push(line),
          spawnFn: ((_cmd: string) => {
            const child = Object.assign(new EventEmitter(), { unref: () => undefined })
            queueMicrotask(() => child.emit('error', new Error('EACCES')))
            return child
          }) as unknown as typeof import('node:child_process').spawn,
        })
      ).rejects.toThrow(/EACCES/)
      expect(errOut).toEqual([])
    } finally {
      lock.release()
    }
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
  })

  it('install-cli-shim refuses overwrite without --force and replaces symlinks without touching target', () => {
    if (process.platform === 'win32') return
    const binDir = makeDir('openpi-shim-')
    const targetFile = path.join(binDir, 'original-target')
    fs.writeFileSync(targetFile, 'do-not-clobber\n', { mode: 0o755 })
    const shimPath = path.join(binDir, 'openpi')
    fs.symlinkSync(targetFile, shimPath)
    const script = path.join(REPO_ROOT, 'scripts', 'install-cli-shim.mjs')

    const denied = spawnSync(process.execPath, [script, '--bin-dir', binDir], { encoding: 'utf8' })
    expect(denied.status).toBe(1)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('do-not-clobber\n')

    const forced = spawnSync(process.execPath, [script, '--bin-dir', binDir, '--force'], {
      encoding: 'utf8',
    })
    expect(forced.status).toBe(0)
    expect(fs.lstatSync(shimPath).isSymbolicLink()).toBe(false)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('do-not-clobber\n')
  })
})
