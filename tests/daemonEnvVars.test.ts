import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readControlSocketEnv,
  readDataDirEnv,
  readKeyFileEnv,
  readMasterKeyEnvMeta,
  readReleaseChannelEnv,
  resolveCredentialsDirKeyFile,
  takeBackupPassphraseEnv,
  takeMasterKeyEnv,
  withDataDirOverride,
} from '../daemon/envVars'
import { knownProtectedDataRoots } from '../daemon/hostConfig'
import { loadHeadlessCredentialCipher } from '../daemon/keyFile'
import { scrubLocalBashEnv, scrubPtyEnv } from '../server/services/envScrub'
import { buildMacosSeatbeltProfile, escapeSeatbeltString } from '../server/services/macosSandbox'
import { checkProtectedPath } from '../server/services/protectedPaths'
import {
  clearHardProtectedRoots,
  registerHardProtectedRoots,
} from '../server/services/protectedPathsNorm'

const dirs: string[] = []

function makeDir(prefix = 'coca-env-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/envVars & dual COCA/OPENPI security', () => {
  it('prefers COCA_* over OPENPI_* and overrides inherited OPENPI_DATA_DIR', () => {
    const env: NodeJS.ProcessEnv = {
      COCA_DATA_DIR: '/coca',
      OPENPI_DATA_DIR: '/openpi',
      COCA_KEY_FILE: '/coca.key',
      OPENPI_KEY_FILE: '/openpi.key',
      COCA_MASTER_KEY: 'coca-val',
      OPENPI_MASTER_KEY: 'openpi-val',
      COCA_CONTROL_SOCKET: '/tmp/coca.sock',
      OPENPI_CONTROL_SOCKET: '/tmp/openpi.sock',
      COCA_RELEASE_CHANNEL: 'rc',
      OPENPI_RELEASE_CHANNEL: 'beta',
    }
    expect(readDataDirEnv(env)).toBe('/coca')
    expect(withDataDirOverride({ OPENPI_DATA_DIR: '/old' }, '/new')).toEqual({
      COCA_DATA_DIR: '/new',
    })
    expect(readKeyFileEnv(env)).toEqual({ source: 'COCA_KEY_FILE', filePath: '/coca.key' })
    expect(readMasterKeyEnvMeta(env)).toEqual({ source: 'COCA_MASTER_KEY', value: 'coca-val' })
    expect(readControlSocketEnv(env)).toEqual({
      source: 'COCA_CONTROL_SOCKET',
      value: '/tmp/coca.sock',
    })
    expect(readReleaseChannelEnv(env)).toBe('rc')

    const legacy: NodeJS.ProcessEnv = {
      OPENPI_DATA_DIR: '/openpi',
      OPENPI_KEY_FILE: '/openpi.key',
      OPENPI_MASTER_KEY: 'openpi-val',
      OPENPI_CONTROL_SOCKET: '/tmp/openpi.sock',
      OPENPI_RELEASE_CHANNEL: 'beta',
    }
    expect(readDataDirEnv(legacy)).toBe('/openpi')
    expect(readKeyFileEnv(legacy)).toEqual({ source: 'OPENPI_KEY_FILE', filePath: '/openpi.key' })
    expect(readMasterKeyEnvMeta(legacy)).toEqual({
      source: 'OPENPI_MASTER_KEY',
      value: 'openpi-val',
    })
    expect(readControlSocketEnv(legacy)).toEqual({
      source: 'OPENPI_CONTROL_SOCKET',
      value: '/tmp/openpi.sock',
    })
    expect(readReleaseChannelEnv(legacy)).toBe('beta')
  })

  it('erases BOTH COCA_* and OPENPI_* secret vars unconditionally', () => {
    const masterKeyHex = randomBytes(32).toString('hex')
    const keyEnv: NodeJS.ProcessEnv = {
      COCA_MASTER_KEY: masterKeyHex,
      OPENPI_MASTER_KEY: 'shadowed-secret',
    }
    expect(takeMasterKeyEnv(keyEnv)).toBe(masterKeyHex)
    expect('COCA_MASTER_KEY' in keyEnv).toBe(false)
    expect('OPENPI_MASTER_KEY' in keyEnv).toBe(false)

    const passEnv: NodeJS.ProcessEnv = {
      COCA_BACKUP_PASSPHRASE: 'new-passphrase-value',
      OPENPI_BACKUP_PASSPHRASE: 'old-passphrase-value',
    }
    expect(takeBackupPassphraseEnv(passEnv)).toBe('new-passphrase-value')
    expect('COCA_BACKUP_PASSPHRASE' in passEnv).toBe(false)
    expect('OPENPI_BACKUP_PASSPHRASE' in passEnv).toBe(false)

    const cipherEnv: NodeJS.ProcessEnv = {
      COCA_MASTER_KEY: 'invalid-still-erased',
      OPENPI_MASTER_KEY: masterKeyHex,
    }
    expect(() => loadHeadlessCredentialCipher({ env: cipherEnv })).toThrow(/32 bytes/)
    expect('COCA_MASTER_KEY' in cipherEnv).toBe(false)
    expect('OPENPI_MASTER_KEY' in cipherEnv).toBe(false)
  })

  it('resolves CREDENTIALS_DIRECTORY/coca-master-key with fallback to openpi-master-key', () => {
    const credsDir = makeDir('coca-creds-')
    const legacyKey = path.join(credsDir, 'openpi-master-key')
    fs.writeFileSync(legacyKey, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
    expect(resolveCredentialsDirKeyFile({ CREDENTIALS_DIRECTORY: credsDir })).toBe(legacyKey)

    const cocaKey = path.join(credsDir, 'coca-master-key')
    fs.writeFileSync(cocaKey, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
    expect(resolveCredentialsDirKeyFile({ CREDENTIALS_DIRECTORY: credsDir })).toBe(cocaKey)
  })

  it('scrubs both COCA_* and OPENPI_* secret vars from bash/MCP and PTY environments', () => {
    const raw: NodeJS.ProcessEnv = {
      PATH: '/usr/bin:/bin',
      COCA_MASTER_KEY: 'secret-1',
      OPENPI_MASTER_KEY: 'secret-2',
      COCA_BACKUP_PASSPHRASE: 'secret-3',
      OPENPI_BACKUP_PASSPHRASE: 'secret-4',
      CREDENTIALS_DIRECTORY: '/run/creds',
      COCA_DATA_DIR: '/home/u/.coca',
      OPENPI_DATA_DIR: '/home/u/.openpi-daemon',
    }
    for (const scrubbed of [scrubPtyEnv(raw), scrubLocalBashEnv(raw)]) {
      expect(scrubbed.PATH).toBe('/usr/bin:/bin')
      expect(scrubbed.COCA_MASTER_KEY).toBeUndefined()
      expect(scrubbed.OPENPI_MASTER_KEY).toBeUndefined()
      expect(scrubbed.COCA_BACKUP_PASSPHRASE).toBeUndefined()
      expect(scrubbed.OPENPI_BACKUP_PASSPHRASE).toBeUndefined()
      expect(scrubbed.CREDENTIALS_DIRECTORY).toBeUndefined()
      expect(scrubbed.COCA_DATA_DIR).toBeUndefined()
      expect(scrubbed.OPENPI_DATA_DIR).toBeUndefined()
    }
  })

  it('hard-protects active and legacy data roots in both policy checks and OS sandbox profile', () => {
    const fakeHome = makeDir('coca-home-')
    const active = path.join(fakeHome, '.coca')
    const legacyDaemon = path.join(fakeHome, '.openpi-daemon')
    const legacyApp = path.join(fakeHome, 'Library', 'Application Support', 'OpenPi')
    const ws = path.join(fakeHome, 'ws')
    const sbTmp = path.join(fakeHome, 'sb-tmp')
    for (const d of [active, legacyDaemon, legacyApp, ws, sbTmp]) {
      fs.mkdirSync(d, { recursive: true })
    }
    const roots = knownProtectedDataRoots(active, {
      platform: 'darwin',
      env: {},
      homeDir: fakeHome,
    })
    registerHardProtectedRoots(roots)

    expect(checkProtectedPath(path.join(legacyDaemon, 'master.key'))?.level).toBe('hard')
    expect(checkProtectedPath(path.join(legacyApp, 'master.key'))?.level).toBe('hard')
    expect(checkProtectedPath(path.join(active, 'openpi.sqlite'))?.level).toBe('hard')

    const profile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: fakeHome,
    })
    expect(profile).toContain(escapeSeatbeltString(fs.realpathSync(legacyDaemon)))
    expect(profile).toContain(escapeSeatbeltString(fs.realpathSync(legacyApp)))
    expect(profile).toContain(escapeSeatbeltString(fs.realpathSync(active)))
  })
})
