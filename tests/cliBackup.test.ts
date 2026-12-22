import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createBackup } from '../daemon/backupCore'
import { assertSafeBackupRelPath, readAndValidateManifest } from '../daemon/backupManifest'
import { restoreBackup } from '../daemon/backupRestore'
import { runBackupCommand, runRestoreCommand } from '../daemon/cli/backupCommand'
import { acquireDaemonLock } from '../daemon/lock'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite` with `DatabaseSync`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

const dirs: string[] = []

function makeDir(prefix = 'openpi-bak-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writePrivate(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o600 })
  if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600)
}

function seedDataDir(keyHex: string, externalKeyPath?: string): string {
  const dataDir = makeDir('openpi-data-')
  const db = new DatabaseSync(path.join(dataDir, 'openpi.sqlite'))
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);')
  db.prepare('INSERT INTO items (name) VALUES (?)').run('hello-backup')
  db.close()

  const cfg: Record<string, unknown> = { host: '127.0.0.1', port: 8788 }
  if (externalKeyPath) {
    writePrivate(externalKeyPath, `${keyHex}\n`)
    cfg.keyFile = externalKeyPath
  } else {
    writePrivate(path.join(dataDir, 'master.key'), `${keyHex}\n`)
  }
  writePrivate(path.join(dataDir, 'daemon.json'), JSON.stringify(cfg))
  writePrivate(path.join(dataDir, 'ssh_known_hosts'), 'example.com ssh-ed25519 AAAA\n')

  // Runtime artifacts that must be excluded from backups.
  writePrivate(path.join(dataDir, 'local-attach.token'), 'secret-token\n')
  writePrivate(path.join(dataDir, 'daemon.log'), 'log line\n')
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'uploads', 'tmp.bin'), 'upload-bytes')
  return dataDir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('openpi backup & restore', () => {
  it('backs up and restores SQLite, config, ssh_known_hosts, excluding runtime artifacts', async () => {
    const keyHex = randomBytes(32).toString('hex')
    const dataDir = seedDataDir(keyHex)
    const destDir = path.join(makeDir('openpi-dst-'), 'snap1')
    const targetDir = path.join(makeDir('openpi-tgt-'), 'restored')

    const created = await createBackup({ dataDir, destDir, version: '0.11.1' })
    const fileNames = created.manifest.files.map((f) => f.path)
    expect(fileNames).toEqual(['daemon.json', 'openpi.sqlite', 'ssh_known_hosts'])
    expect(created.manifest.includes.key).toBe(false)
    expect(created.manifest.keyLocation).toBe('in_data_dir')
    expect(fs.existsSync(path.join(destDir, 'local-attach.token'))).toBe(false)
    expect(fs.existsSync(path.join(destDir, 'daemon.log'))).toBe(false)
    expect(fs.existsSync(path.join(destDir, 'uploads'))).toBe(false)

    const restored = await restoreBackup({ backupDir: destDir, targetDir, version: '0.11.1' })
    expect(restored.restoredFiles).toBe(3)
    expect(restored.restoredKey).toBe(false)
    expect(fs.existsSync(path.join(targetDir, 'master.key'))).toBe(false)
    expect(fs.readFileSync(path.join(targetDir, 'ssh_known_hosts'), 'utf8')).toContain(
      'example.com'
    )

    const db = new DatabaseSync(path.join(targetDir, 'openpi.sqlite'), { readOnly: true })
    const row = db.prepare('SELECT name FROM items WHERE id = 1').get() as { name: string }
    db.close()
    expect(row.name).toBe('hello-backup')
    if (process.platform !== 'win32') {
      expect(fs.statSync(targetDir).mode & 0o777).toBe(0o700)
      expect(fs.statSync(path.join(targetDir, 'openpi.sqlite')).mode & 0o777).toBe(0o600)
    }
  })

  it('refuses backup and restore while a daemon lock is live', async () => {
    const dataDir = seedDataDir(randomBytes(32).toString('hex'))
    const destDir = path.join(makeDir(), 'snap-locked')
    const lock = acquireDaemonLock(dataDir, { version: '0.11.1' })
    try {
      await expect(createBackup({ dataDir, destDir, version: '0.11.1' })).rejects.toThrow(
        /already using/
      )
    } finally {
      lock.release()
    }
    await createBackup({ dataDir, destDir, version: '0.11.1' })

    const targetDir = makeDir('openpi-live-tgt-')
    const tgtLock = acquireDaemonLock(targetDir, { version: '0.11.1' })
    try {
      await expect(
        restoreBackup({ backupDir: destDir, targetDir, force: true, version: '0.11.1' })
      ).rejects.toThrow(/already using/)
    } finally {
      tgtLock.release()
    }
  })

  it('encrypts external key with --include-key, erases env passphrase, supports --skip-key and wrong passphrase rejection', async () => {
    const keyHex = randomBytes(32).toString('hex')
    const extDir = makeDir('openpi-ext-')
    const extKeyPath = path.join(extDir, 'outside.key')
    const dataDir = seedDataDir(keyHex, extKeyPath)
    const destDir = path.join(makeDir(), 'snap-enc')
    const targetDir = path.join(makeDir(), 'restored-enc')

    const backupEnv: NodeJS.ProcessEnv = { OPENPI_BACKUP_PASSPHRASE: 'correct-horse-battery' }
    expect(
      await runBackupCommand(['--data-dir', dataDir, '--include-key', '--json', destDir], {
        version: '0.11.1',
        env: backupEnv,
        stdout: () => {},
      })
    ).toBe(0)
    expect(backupEnv.OPENPI_BACKUP_PASSPHRASE).toBeUndefined()
    expect(readAndValidateManifest(destDir).keyLocation).toBe('external')

    // Wrong passphrase must fail BEFORE creating or mutating targetDir.
    await expect(
      restoreBackup({
        backupDir: destDir,
        targetDir,
        passphrase: 'wrong-passphrase-1',
        version: '0.11.1',
      })
    ).rejects.toThrow(/Wrong backup passphrase/)
    expect(fs.existsSync(targetDir)).toBe(false)

    // External key restores inside <targetDir>/master.key with notice (never writes to extKeyPath).
    fs.writeFileSync(extKeyPath, 'external-untouched\n')
    const restoreEnv: NodeJS.ProcessEnv = { OPENPI_BACKUP_PASSPHRASE: 'correct-horse-battery' }
    const out: string[] = []
    expect(
      await runRestoreCommand(['--data-dir', targetDir, '--json', destDir], {
        version: '0.11.1',
        env: restoreEnv,
        stdout: (line) => out.push(line),
      })
    ).toBe(0)
    expect(restoreEnv.OPENPI_BACKUP_PASSPHRASE).toBeUndefined()
    expect(fs.readFileSync(extKeyPath, 'utf8')).toBe('external-untouched\n')
    expect(fs.readFileSync(path.join(targetDir, 'master.key'), 'utf8').trim()).toBe(keyHex)
    const parsed = JSON.parse(out[0] ?? '{}') as { notices: string[] }
    expect(parsed.notices.join('\n')).toContain('daemon.json:keyFile still points to')

    // --skip-key skips master.key without requiring a passphrase.
    const skipDir = path.join(makeDir(), 'restored-skip')
    const skipped = await restoreBackup({
      backupDir: destDir,
      targetDir: skipDir,
      skipKey: true,
      version: '0.11.1',
    })
    expect(skipped.restoredKey).toBe(false)
    expect(fs.existsSync(path.join(skipDir, 'master.key'))).toBe(false)
  })

  it('rejects tampered SHA-256, corrupt SQLite, and unsafe manifest paths', async () => {
    const dataDir = seedDataDir(randomBytes(32).toString('hex'))
    const destDir = path.join(makeDir(), 'snap-tamper')
    await createBackup({ dataDir, destDir, version: '0.11.1' })

    const cfgPath = path.join(destDir, 'daemon.json')
    const origCfg = fs.readFileSync(cfgPath, 'utf8')
    fs.writeFileSync(cfgPath, '{"tampered":true}\n')
    await expect(
      restoreBackup({ backupDir: destDir, targetDir: path.join(makeDir(), 't'), version: '0.11.1' })
    ).rejects.toThrow(/SHA-256 mismatch/)
    fs.writeFileSync(cfgPath, origCfg)

    // Corrupt openpi.sqlite and update its digest in manifest to isolate PRAGMA quick_check failure.
    const corruptDb = path.join(destDir, 'openpi.sqlite')
    const garbage = Buffer.from('not-a-sqlite-database-at-all')
    fs.writeFileSync(corruptDb, garbage)
    const { sha256File } = await import('../daemon/backupCrypto')
    const manifestPath = path.join(destDir, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      files: Array<{ path: string; sha256: string; bytes: number }>
    }
    const dbEntry = manifest.files.find((f) => f.path === 'openpi.sqlite')
    if (dbEntry) Object.assign(dbEntry, sha256File(corruptDb))
    fs.writeFileSync(manifestPath, JSON.stringify(manifest))
    await expect(
      restoreBackup({
        backupDir: destDir,
        targetDir: path.join(makeDir(), 't2'),
        version: '0.11.1',
      })
    ).rejects.toThrow()

    for (const bad of ['../evil', '/etc/passwd', 'a\\b', 'CON', 'COM1.txt', 'daemon.lock']) {
      expect(() => assertSafeBackupRelPath(bad)).toThrow()
    }
    if (process.platform !== 'win32') {
      const symDir = makeDir('openpi-sym-bak-')
      const ext = path.join(makeDir(), 'manifest.json')
      fs.writeFileSync(ext, '{}')
      fs.symlinkSync(ext, path.join(symDir, 'manifest.json'))
      expect(() => readAndValidateManifest(symDir)).toThrow()
    }
  })

  it('rotates existing target with --force and rolls back on swap failure', async () => {
    const dataDir = seedDataDir(randomBytes(32).toString('hex'))
    const destDir = path.join(makeDir(), 'snap-swap')
    await createBackup({ dataDir, destDir, version: '0.11.1' })

    const targetParent = makeDir('openpi-existing-parent-')
    const targetDir = path.join(targetParent, 'target')
    fs.mkdirSync(targetDir)
    fs.writeFileSync(path.join(targetDir, 'keep.txt'), 'original')
    await expect(
      restoreBackup({ backupDir: destDir, targetDir, version: '0.11.1' })
    ).rejects.toThrow(/not empty/)

    let calls = 0
    await expect(
      restoreBackup({
        backupDir: destDir,
        targetDir,
        force: true,
        version: '0.11.1',
        rename: (from, to) => {
          calls += 1
          if (calls === 2) throw new Error('EXDEV simulated')
          fs.renameSync(from, to)
        },
      })
    ).rejects.toThrow(/EXDEV simulated/)
    expect(fs.readFileSync(path.join(targetDir, 'keep.txt'), 'utf8')).toBe('original')

    const res = await restoreBackup({
      backupDir: destDir,
      targetDir,
      force: true,
      version: '0.11.1',
    })
    expect(res.preRestoreDir).toBeDefined()
    expect(res.preRestoreDir && fs.existsSync(path.join(res.preRestoreDir, 'keep.txt'))).toBe(true)
    expect(fs.existsSync(path.join(targetDir, 'openpi.sqlite'))).toBe(true)
  })

  it('prefers COCA_BACKUP_PASSPHRASE and erases both COCA and OPENPI passphrase env vars', async () => {
    const dataDir = seedDataDir(randomBytes(32).toString('hex'))
    const destDir = path.join(makeDir('coca-bak-pass-'), 'snap-pass')
    const env: NodeJS.ProcessEnv = {
      COCA_BACKUP_PASSPHRASE: 'coca-strong-passphrase-1234',
      OPENPI_BACKUP_PASSPHRASE: 'openpi-old-passphrase-5678',
    }
    const backupOut: string[] = []
    expect(
      await runBackupCommand([destDir, '--data-dir', dataDir, '--include-key', '--json'], {
        env,
        version: '0.11.1',
        stdout: (line) => backupOut.push(line),
      })
    ).toBe(0)
    expect('COCA_BACKUP_PASSPHRASE' in env).toBe(false)
    expect('OPENPI_BACKUP_PASSPHRASE' in env).toBe(false)

    const restoreDir = path.join(makeDir('coca-bak-restore-'), 'restored')
    const restoreEnv: NodeJS.ProcessEnv = {
      COCA_BACKUP_PASSPHRASE: 'coca-strong-passphrase-1234',
      OPENPI_BACKUP_PASSPHRASE: 'wrong-legacy-passphrase',
    }
    expect(
      await runRestoreCommand([destDir, '--data-dir', restoreDir, '--json'], {
        env: restoreEnv,
        version: '0.11.1',
        stdout: () => {},
      })
    ).toBe(0)
    expect('COCA_BACKUP_PASSPHRASE' in restoreEnv).toBe(false)
    expect('OPENPI_BACKUP_PASSPHRASE' in restoreEnv).toBe(false)
  })
})
