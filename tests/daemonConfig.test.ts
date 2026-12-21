import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyDaemonConfigSet,
  daemonConfigPath,
  readDaemonConfig,
  writeDaemonConfig,
} from '../daemon/daemonConfig'
import { loadHeadlessCredentialCipher } from '../daemon/keyFile'

const dirs: string[] = []

function makeDir(prefix = 'openpi-cfg-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writeKey(filePath: string): string {
  const hex = randomBytes(32).toString('hex')
  fs.writeFileSync(filePath, `${hex}\n`, { mode: 0o600 })
  if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600)
  return hex
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/daemonConfig', () => {
  it('writes 0600 daemon.json atomically and enforces schema rules', () => {
    const dataDir = makeDir()
    const keyFile = path.join(dataDir, 'master.key')
    const savedPath = writeDaemonConfig(dataDir, {
      host: '127.0.0.1',
      port: 8788,
      ui: 'renderer',
      trustProxy: true,
      allowedOrigins: ['https://example.ts.net/'],
      controlEnabled: true,
      keyFile,
    })
    expect(savedPath).toBe(daemonConfigPath(dataDir))
    if (process.platform !== 'win32') {
      expect(fs.statSync(savedPath).mode & 0o777).toBe(0o600)
    }
    const loaded = readDaemonConfig(dataDir)
    expect(loaded).toEqual({
      host: '127.0.0.1',
      port: 8788,
      ui: 'renderer',
      trustProxy: true,
      allowedOrigins: ['https://example.ts.net'],
      controlEnabled: true,
      keyFile,
    })

    // Rejects raw 64-hex key material, relative keyFile, unknown keys, and conflicting binds.
    const rawHex = randomBytes(32).toString('hex')
    expect(() => writeDaemonConfig(dataDir, { keyFile: rawHex })).toThrow(/raw master key/i)
    expect(() => writeDaemonConfig(dataDir, { keyFile: 'relative/master.key' })).toThrow(
      /absolute/i
    )
    expect(() => writeDaemonConfig(dataDir, { localAttachToken: true })).toThrow(/socketPath/i)
    expect(() =>
      writeDaemonConfig(dataDir, { host: '127.0.0.1', socketPath: '/tmp/a.sock' })
    ).toThrow(/combine/i)
    expect(() => writeDaemonConfig(dataDir, { allowedOrigins: ['*'] })).toThrow(/Wildcard/)

    fs.writeFileSync(savedPath, JSON.stringify({ unknownKey: true }), { mode: 0o600 })
    expect(() => readDaemonConfig(dataDir)).toThrow(/Invalid daemon config/)
  })

  it('rejects symlinks and unsafe POSIX permissions on daemon.json', () => {
    if (process.platform === 'win32') return
    const dataDir = makeDir()
    const cfgPath = daemonConfigPath(dataDir)
    fs.writeFileSync(cfgPath, '{"port":8788}\n', { mode: 0o644 })
    fs.chmodSync(cfgPath, 0o644)
    expect(() => readDaemonConfig(dataDir)).toThrow(/chmod 600/)

    const target = path.join(dataDir, 'real.json')
    fs.writeFileSync(target, '{"port":8788}\n', { mode: 0o600 })
    fs.unlinkSync(cfgPath)
    fs.symlinkSync(target, cfgPath)
    expect(() => readDaemonConfig(dataDir)).toThrow(/symlink/i)
  })

  it('supports applyDaemonConfigSet updates and clearing', () => {
    const dataDir = makeDir()
    const keyFile = path.join(dataDir, 'master.key')
    let cfg = applyDaemonConfigSet({}, 'port', '8788')
    cfg = applyDaemonConfigSet(cfg, 'trustProxy', 'true')
    cfg = applyDaemonConfigSet(cfg, 'allowedOrigins', 'https://a.ts.net, https://b.ts.net')
    cfg = applyDaemonConfigSet(cfg, 'keyFile', keyFile)
    expect(cfg).toEqual({
      port: 8788,
      trustProxy: true,
      allowedOrigins: ['https://a.ts.net', 'https://b.ts.net'],
      keyFile,
    })
    cfg = applyDaemonConfigSet(cfg, 'allowedOrigins', '')
    cfg = applyDaemonConfigSet(cfg, 'port', 'unset')
    expect(cfg).toEqual({ trustProxy: true, keyFile })
    expect(() => applyDaemonConfigSet({}, 'port', '99999')).toThrow(/Invalid port|<=65535|65535/)
    expect(() => applyDaemonConfigSet({}, 'trustProxy', 'maybe')).toThrow(/boolean/)
  })

  it('resolves keyFile precedence: env OPENPI_KEY_FILE > CREDENTIALS_DIRECTORY > config keyFile > OPENPI_MASTER_KEY', () => {
    const dir = makeDir()
    const envKeyPath = path.join(dir, 'env.key')
    const cfgKeyPath = path.join(dir, 'cfg.key')
    const credsDir = path.join(dir, 'creds')
    fs.mkdirSync(credsDir, { mode: 0o700 })
    const credKeyPath = path.join(credsDir, 'openpi-master-key')
    writeKey(envKeyPath)
    writeKey(cfgKeyPath)
    writeKey(credKeyPath)
    const inlineKey = randomBytes(32).toString('hex')

    expect(
      loadHeadlessCredentialCipher({
        env: { OPENPI_KEY_FILE: envKeyPath, OPENPI_MASTER_KEY: inlineKey },
        keyFile: cfgKeyPath,
      }).source
    ).toBe('key_file')
    expect(
      loadHeadlessCredentialCipher({
        env: { CREDENTIALS_DIRECTORY: credsDir, OPENPI_MASTER_KEY: inlineKey },
        keyFile: cfgKeyPath,
      }).source
    ).toBe('credentials_dir')
    expect(
      loadHeadlessCredentialCipher({
        env: { OPENPI_MASTER_KEY: inlineKey },
        keyFile: cfgKeyPath,
      }).source
    ).toBe('key_file')
    expect(
      loadHeadlessCredentialCipher({
        env: { OPENPI_MASTER_KEY: inlineKey },
      }).source
    ).toBe('env')
    expect(loadHeadlessCredentialCipher({ env: {} }).source).toBe('unavailable')
  })
})
