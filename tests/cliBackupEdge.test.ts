import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createBackup } from '../daemon/backupCore'
import { sha256File } from '../daemon/backupCrypto'
import { readAndValidateManifest } from '../daemon/backupManifest'
import { formatKeyFileFixCmd, restoreBackup } from '../daemon/backupRestore'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite` with `DatabaseSync`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

const dirs: string[] = []

function makeDir(prefix = 'openpi-bak-edge-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writePrivate(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o600 })
  if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600)
}

function seedInDataKeyDir(keyHex: string): string {
  const dataDir = makeDir()
  const db = new DatabaseSync(path.join(dataDir, 'openpi.sqlite'))
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);')
  db.close()
  const keyPath = path.join(dataDir, 'master.key')
  writePrivate(keyPath, `${keyHex}\n`)
  writePrivate(path.join(dataDir, 'daemon.json'), JSON.stringify({ keyFile: keyPath }))
  return dataDir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('openpi backup & restore security edges', () => {
  it('blocks nested/..prefixed destinations and symlinked-parent overlap', async () => {
    const dataDir = seedInDataKeyDir(randomBytes(32).toString('hex'))
    await expect(
      createBackup({ dataDir, destDir: path.join(dataDir, '..backup'), version: '0.11.1' })
    ).rejects.toThrow(/outside/)
    if (process.platform !== 'win32') {
      const parentLink = path.join(makeDir(), 'data-link')
      fs.symlinkSync(dataDir, parentLink)
      await expect(
        createBackup({ dataDir, destDir: path.join(parentLink, 'nested'), version: '0.11.1' })
      ).rejects.toThrow(/outside/)
    }

    const bakDir = path.join(makeDir(), 'bak')
    await createBackup({ dataDir, destDir: bakDir, version: '0.11.1' })
    await expect(
      restoreBackup({
        backupDir: bakDir,
        targetDir: path.join(bakDir, '..restore'),
        version: '0.11.1',
      })
    ).rejects.toThrow(/overlap/)
  })

  it('surfaces stale daemon.json:keyFile notice for in_data_dir key restored to new dir', async () => {
    const keyHex = randomBytes(32).toString('hex')
    const dataDir = seedInDataKeyDir(keyHex)
    const bakDir = path.join(makeDir(), 'bak-key')
    await createBackup({
      dataDir,
      destDir: bakDir,
      includeKey: true,
      passphrase: 'strong-passphrase-1',
      version: '0.11.1',
    })
    expect(readAndValidateManifest(bakDir).keyLocation).toBe('in_data_dir')

    const restoredDir = path.join(makeDir(), 'new-target')
    const res = await restoreBackup({
      backupDir: bakDir,
      targetDir: restoredDir,
      passphrase: 'strong-passphrase-1',
      version: '0.11.1',
    })
    expect(res.restoredKey).toBe(true)
    expect(res.notices.join('\n')).toContain('daemon.json:keyFile still points to')
  })

  it('rejects tampered master.key.enc and rogue openpi.sqlite-wal in backupDir', async () => {
    const dataDir = seedInDataKeyDir(randomBytes(32).toString('hex'))
    const bakDir = path.join(makeDir(), 'bak-wal')
    await createBackup({
      dataDir,
      destDir: bakDir,
      includeKey: true,
      passphrase: 'strong-passphrase-1',
      version: '0.11.1',
    })

    // Tamper master.key.enc and verify SHA-256 rejection.
    const encPath = path.join(bakDir, 'master.key.enc')
    const origEnc = fs.readFileSync(encPath, 'utf8')
    fs.writeFileSync(encPath, `${origEnc} `)
    await expect(
      restoreBackup({
        backupDir: bakDir,
        targetDir: path.join(makeDir(), 't1'),
        passphrase: 'strong-passphrase-1',
        version: '0.11.1',
      })
    ).rejects.toThrow(/SHA-256 mismatch/)
    fs.writeFileSync(encPath, origEnc)

    // Corrupt openpi.sqlite bytes while placing a valid WAL sidecar (manifest updated to corrupt db).
    const dbPath = path.join(bakDir, 'openpi.sqlite')
    fs.writeFileSync(dbPath, Buffer.from('corrupt-db-bytes'))
    fs.writeFileSync(`${dbPath}-wal`, Buffer.from('fake-wal'))
    const manifestPath = path.join(bakDir, 'manifest.json')
    // SAFETY: manifest was written by createBackup immediately above in this test.
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      files: Array<{ path: string; sha256: string; bytes: number }>
    }
    const dbEntry = manifest.files.find((f) => f.path === 'openpi.sqlite')
    if (dbEntry) Object.assign(dbEntry, sha256File(dbPath))
    fs.writeFileSync(manifestPath, JSON.stringify(manifest))
    await expect(
      restoreBackup({
        backupDir: bakDir,
        targetDir: path.join(makeDir(), 't2'),
        skipKey: true,
        version: '0.11.1',
      })
    ).rejects.toThrow()
    expect(fs.existsSync(path.join(bakDir, 'openpi.sqlite-shm'))).toBe(false)
  })

  it('reports preRestoreDir when target is concurrently recreated during swap failure', async () => {
    const dataDir = seedInDataKeyDir(randomBytes(32).toString('hex'))
    const bakDir = path.join(makeDir(), 'bak-race')
    await createBackup({ dataDir, destDir: bakDir, version: '0.11.1' })

    const parent = makeDir('openpi-race-parent-')
    const targetDir = path.join(parent, 'target')
    fs.mkdirSync(targetDir)
    fs.writeFileSync(path.join(targetDir, 'keep.txt'), 'old')
    let calls = 0
    let caughtMessage = ''
    try {
      await restoreBackup({
        backupDir: bakDir,
        targetDir,
        force: true,
        version: '0.11.1',
        rename: (from, to) => {
          calls += 1
          if (calls === 1) {
            fs.renameSync(from, to)
            fs.mkdirSync(targetDir)
            return
          }
          throw new Error('concurrent recreate')
        },
      })
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err)
    }
    const match = /target was recreated concurrently\. Previous data preserved at: (.+)/.exec(
      caughtMessage
    )
    expect(match).not.toBeNull()
    expect(match?.[1] && fs.existsSync(path.join(match[1], 'keep.txt'))).toBe(true)
  })

  it('warns when restored daemon.json omits keyFile for an in_data_dir key', async () => {
    const keyHex = randomBytes(32).toString('hex')
    const dataDir = makeDir()
    const db = new DatabaseSync(path.join(dataDir, 'openpi.sqlite'))
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY);')
    db.close()
    const keyPath = path.join(dataDir, 'master.key')
    writePrivate(keyPath, `${keyHex}\n`)
    writePrivate(path.join(dataDir, 'daemon.json'), JSON.stringify({ host: '127.0.0.1' }))

    const bakDir = path.join(makeDir(), 'bak-nokeycfg')
    await createBackup({
      dataDir,
      destDir: bakDir,
      includeKey: true,
      passphrase: 'strong-passphrase-1',
      env: { OPENPI_KEY_FILE: keyPath },
      version: '0.11.1',
    })
    expect(readAndValidateManifest(bakDir).keyLocation).toBe('in_data_dir')

    const targetDir = path.join(makeDir(), 'restored-nokeycfg')
    const res = await restoreBackup({
      backupDir: bakDir,
      targetDir,
      passphrase: 'strong-passphrase-1',
      version: '0.11.1',
    })
    const notice = res.notices.join('\n')
    expect(notice).toContain('daemon.json does not set keyFile')
    expect(notice).toContain(
      formatKeyFileFixCmd(path.join(targetDir, 'master.key'), targetDir, process.platform)
    )
    expect(formatKeyFileFixCmd("/tmp/a b'c/master.key", "/tmp/a b'c", 'darwin')).toBe(
      `openpi config set keyFile '/tmp/a b'\\''c/master.key' --data-dir '/tmp/a b'\\''c'`
    )
    expect(
      formatKeyFileFixCmd('C:\\Users\\Alice Smith\\master.key', 'C:\\Users\\Alice Smith', 'win32')
    ).toBe(
      'openpi config set keyFile "C:\\Users\\Alice Smith\\master.key" --data-dir "C:\\Users\\Alice Smith"'
    )
    expect(formatKeyFileFixCmd('\\\\srv\\sh\\master.key', '\\\\srv\\sh\\', 'win32')).toBe(
      'openpi config set keyFile "\\\\srv\\sh\\master.key" --data-dir "\\\\srv\\sh\\\\"'
    )
  })

  it('captures committed rows residing only in WAL without copying WAL sidecars', async () => {
    const dataDir = makeDir()
    const dbPath = path.join(dataDir, 'openpi.sqlite')
    const writer = new DatabaseSync(dbPath)
    writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;')
    writer.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);')
    writer.prepare('INSERT INTO items (name) VALUES (?)').run('base-row')
    // Flush base schema + base-row into the main file so only wal-only-row sits in the WAL.
    writer.exec('PRAGMA wal_checkpoint(FULL);')

    // Hold an open read transaction so closing writer cannot checkpoint the WAL.
    const reader = new DatabaseSync(dbPath, { readOnly: true })
    try {
      reader.exec('BEGIN;')
      reader.prepare('SELECT count(*) FROM items').get()
      writer.prepare('INSERT INTO items (name) VALUES (?)').run('wal-only-row')
      writer.close()

      expect(fs.statSync(`${dbPath}-wal`).size).toBeGreaterThan(0)
      const plainCopyDir = makeDir('openpi-plain-')
      fs.copyFileSync(dbPath, path.join(plainCopyDir, 'openpi.sqlite'))
      const plainDb = new DatabaseSync(path.join(plainCopyDir, 'openpi.sqlite'), { readOnly: true })
      const plainRows = plainDb.prepare('SELECT name FROM items').all() as Array<{ name: string }>
      plainDb.close()
      expect(plainRows.some((r) => r.name === 'wal-only-row')).toBe(false)

      const bakDir = path.join(makeDir(), 'bak-wal-rows')
      await createBackup({ dataDir, destDir: bakDir, version: '0.11.1' })
      expect(fs.existsSync(path.join(bakDir, 'openpi.sqlite-wal'))).toBe(false)
      expect(fs.existsSync(path.join(bakDir, 'openpi.sqlite-shm'))).toBe(false)

      const targetDir = path.join(makeDir(), 'restored-wal')
      await restoreBackup({ backupDir: bakDir, targetDir, version: '0.11.1' })
      const restoredDb = new DatabaseSync(path.join(targetDir, 'openpi.sqlite'), { readOnly: true })
      const restoredRows = restoredDb.prepare('SELECT name FROM items').all() as Array<{
        name: string
      }>
      restoredDb.close()
      expect(restoredRows.map((r) => r.name)).toContain('wal-only-row')
    } finally {
      reader.close()
    }
  })
})
