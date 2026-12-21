import { EventEmitter } from 'node:events'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatUrlHost } from '../daemon/bind'
import { runMigrateKeyCommand } from '../daemon/cli/attachAndMigrate'
import { runDoctorCommand } from '../daemon/cli/doctorCommand'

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

describe('openpi CLI doctor and migrate-key edge cases', () => {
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
  })

  it('doctor fails on broken symlinks for data_dir and CREDENTIALS_DIRECTORY key', async () => {
    if (process.platform === 'win32') return
    const dir = makeDir()
    const brokenData = path.join(dir, 'broken-data')
    fs.symlinkSync(path.join(dir, 'nonexistent-target'), brokenData)
    const docOut: string[] = []
    const code = await runDoctorCommand(['--data-dir', brokenData, '--json'], {
      repoRoot: REPO_ROOT,
      env: { HOME: dir },
      nodeVersion: 'v22.19.0',
      stdout: (line) => docOut.push(line),
    })
    expect(code).toBe(1)
    const parsed = JSON.parse(docOut[0]) as { checks: Array<{ name: string; status: string }> }
    expect(parsed.checks.find((c) => c.name === 'data_dir')?.status).toBe('fail')

    const credsDir = path.join(dir, 'creds')
    fs.mkdirSync(credsDir, { mode: 0o700 })
    fs.symlinkSync(path.join(dir, 'missing.key'), path.join(credsDir, 'openpi-master-key'))
    const okData = makeDir('openpi-doc-ok-')
    const credsOut: string[] = []
    const credsCode = await runDoctorCommand(['--data-dir', okData, '--json'], {
      repoRoot: REPO_ROOT,
      env: { HOME: dir, CREDENTIALS_DIRECTORY: credsDir },
      nodeVersion: 'v22.19.0',
      stdout: (line) => credsOut.push(line),
    })
    expect(credsCode).toBe(1)
    const credsParsed = JSON.parse(credsOut[0]) as {
      checks: Array<{ name: string; status: string }>
    }
    expect(credsParsed.checks.find((c) => c.name === 'master_key')?.status).toBe('fail')
  })
})
