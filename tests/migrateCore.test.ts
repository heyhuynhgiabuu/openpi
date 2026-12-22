import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { readDaemonConfig } from '../daemon/daemonConfig'
import { acquireDaemonLock } from '../daemon/lock'
import { migrateDataDir } from '../daemon/migrateCore'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite` with `DatabaseSync`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

const dirs: string[] = []

function makeDir(prefix = 'coca-mig-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writePrivate(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(filePath, content, { mode: 0o600 })
  if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600)
}

function seedLegacyDir(options?: {
  nestedKey?: boolean
  externalKeyPath?: string
  socketPath?: string
  withUncheckpointedWal?: boolean
}): { fromDir: string; keyHex: string; keepOpenDb?: NodeDatabaseSync } {
  const fromDir = makeDir('coca-legacy-')
  const keyHex = randomBytes(32).toString('hex')
  const dbPath = path.join(fromDir, 'openpi.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);')
  db.prepare('INSERT INTO items (name) VALUES (?)').run('base-row')
  if (options?.withUncheckpointedWal) {
    // Keep WAL file populated on disk without checkpointing before closing (truncate=0 skip).
    db.exec('PRAGMA wal_autocheckpoint = 0;')
    db.prepare('INSERT INTO items (name) VALUES (?)').run('wal-only-row')
    // Leave connection open? No, caller closes or uses separate copy; here verify after clean close with wal present.
  }
  const cfg: Record<string, unknown> = { host: '127.0.0.1', port: 8788 }
  if (options?.externalKeyPath) {
    writePrivate(options.externalKeyPath, `${keyHex}\n`)
    cfg.keyFile = options.externalKeyPath
  } else if (options?.nestedKey) {
    const nested = path.join(fromDir, 'keys', 'master.key')
    writePrivate(nested, `${keyHex}\n`)
    cfg.keyFile = nested
  } else {
    const topKey = path.join(fromDir, 'master.key')
    writePrivate(topKey, `${keyHex}\n`)
    cfg.keyFile = topKey
  }
  if (options?.socketPath) {
    delete cfg.host
    cfg.socketPath = options.socketPath
  }
  writePrivate(path.join(fromDir, 'daemon.json'), JSON.stringify(cfg))
  writePrivate(path.join(fromDir, 'ssh_known_hosts'), 'example.com ssh-ed25519 AAAA\n')
  writePrivate(path.join(fromDir, 'local-attach.token'), 'ephemeral-token\n')
  writePrivate(path.join(fromDir, 'daemon.log'), 'log line\n')
  fs.mkdirSync(path.join(fromDir, 'run'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(path.join(fromDir, 'uploads'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(fromDir, 'uploads', 'tmp.bin'), 'ephemeral-upload')
  if (options?.withUncheckpointedWal) {
    return { fromDir, keyHex, keepOpenDb: db }
  }
  db.close()
  return { fromDir, keyHex }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/migrateCore', () => {
  it('migrates SQLite (including uncheckpointed WAL rows), nested in-tree keyFile, and config non-destructively', async () => {
    const { fromDir, keyHex, keepOpenDb } = seedLegacyDir({
      nestedKey: true,
      withUncheckpointedWal: true,
    })
    const parent = makeDir('coca-target-parent-')
    const toDir = path.join(parent, '.coca')
    try {
      const walPath = path.join(fromDir, 'openpi.sqlite-wal')
      expect(fs.existsSync(walPath) && fs.statSync(walPath).size > 0).toBe(true)

      const dry = await migrateDataDir({ fromDir, toDir, dryRun: true, version: '0.11.1' })
      expect(dry.dryRun).toBe(true)
      expect(dry.keyFileRewritten).toBe(true)
      expect(dry.rewrittenKeyFile).toBe(path.join(toDir, 'keys', 'master.key'))
      expect(fs.existsSync(toDir)).toBe(false)
      expect(fs.existsSync(path.join(fromDir, 'daemon.lock'))).toBe(false)

      const res = await migrateDataDir({ fromDir, toDir, version: '0.11.1' })
      expect(res.dryRun).toBe(false)
      expect(res.files).toEqual([
        'daemon.json',
        'keys/master.key',
        'openpi.sqlite',
        'ssh_known_hosts',
      ])
      expect(fs.existsSync(path.join(toDir, 'uploads'))).toBe(false)
      expect(fs.existsSync(path.join(toDir, 'run'))).toBe(false)
      expect(fs.existsSync(path.join(toDir, 'daemon.log'))).toBe(false)
      expect(fs.existsSync(path.join(toDir, 'local-attach.token'))).toBe(false)
      expect(fs.existsSync(path.join(toDir, 'daemon.lock'))).toBe(false)
      expect(res.warnings.some((w) => w.includes('outside Coca'))).toBe(true)

      // Source stays untouched.
      expect(fs.existsSync(path.join(fromDir, 'uploads', 'tmp.bin'))).toBe(true)
      expect(fs.readFileSync(path.join(fromDir, 'keys', 'master.key'), 'utf8')).toBe(`${keyHex}\n`)

      const dstCfg = readDaemonConfig(toDir)
      expect(dstCfg?.keyFile).toBe(path.join(toDir, 'keys', 'master.key'))
      expect(fs.readFileSync(path.join(toDir, 'keys', 'master.key'), 'utf8')).toBe(`${keyHex}\n`)
      if (process.platform !== 'win32') {
        expect(fs.statSync(toDir).mode & 0o777).toBe(0o700)
        expect(fs.statSync(path.join(toDir, 'openpi.sqlite')).mode & 0o777).toBe(0o600)
        expect(fs.statSync(path.join(toDir, 'keys', 'master.key')).mode & 0o777).toBe(0o600)
      }

      const dstDb = new DatabaseSync(path.join(toDir, 'openpi.sqlite'), { readOnly: true })
      const rows = dstDb.prepare('SELECT name FROM items ORDER BY id').all() as Array<{
        name: string
      }>
      dstDb.close()
      expect(rows.map((r) => r.name)).toEqual(['base-row', 'wal-only-row'])
    } finally {
      keepOpenDb?.close()
    }
  })

  it('preserves external keyFile path with warning', async () => {
    const extDir = makeDir('coca-ext-key-')
    const externalKeyPath = path.join(extDir, 'external.key')
    const { fromDir } = seedLegacyDir({ externalKeyPath })
    const toDir = path.join(makeDir('coca-dst-'), '.coca')

    const res = await migrateDataDir({ fromDir, toDir, version: '0.11.1' })
    expect(res.keyFileRewritten).toBe(false)
    expect(res.rewrittenKeyFile).toBeNull()
    expect(readDaemonConfig(toDir)?.keyFile).toBe(externalKeyPath)
    expect(res.warnings.some((w) => w.includes('External daemon.json keyFile'))).toBe(true)
  })

  it.skipIf(process.platform !== 'darwin' && process.platform !== 'win32')(
    'avoids duplicate EEXIST when daemon.json keyFile differs only in case on case-insensitive FS',
    async () => {
      const fromDir = makeDir('coca-case-src-')
      const db = new DatabaseSync(path.join(fromDir, 'openpi.sqlite'))
      db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY);')
      db.close()
      const upperKey = path.join(fromDir, 'MASTER.KEY')
      const keyHex = randomBytes(32).toString('hex')
      writePrivate(upperKey, `${keyHex}\n`)
      writePrivate(path.join(fromDir, 'daemon.json'), JSON.stringify({ keyFile: upperKey }))
      const toDir = path.join(makeDir('coca-case-dst-'), '.coca')

      const res = await migrateDataDir({ fromDir, toDir, version: '0.11.1' })
      expect(res.files).toEqual(['MASTER.KEY', 'daemon.json', 'openpi.sqlite'])
      expect(readDaemonConfig(toDir)?.keyFile).toBe(path.join(toDir, 'MASTER.KEY'))
      expect(fs.readFileSync(path.join(toDir, 'MASTER.KEY'), 'utf8')).toBe(`${keyHex}\n`)
    }
  )

  it('fails closed on live lock, existing target, overlap, socketPath inside source, and symlinks', async () => {
    const { fromDir } = seedLegacyDir()
    const targetParent = makeDir('coca-fail-dst-')
    const existingDir = path.join(targetParent, 'exists')
    fs.mkdirSync(existingDir)

    await expect(
      migrateDataDir({ fromDir, toDir: existingDir, version: '0.11.1' })
    ).rejects.toThrow(/already exists/)

    await expect(
      migrateDataDir({ fromDir, toDir: path.join(fromDir, 'nested'), version: '0.11.1' })
    ).rejects.toThrow(/overlap/)

    const lock = acquireDaemonLock(fromDir, { version: '0.11.1' })
    try {
      await expect(
        migrateDataDir({ fromDir, toDir: path.join(targetParent, 'fresh'), version: '0.11.1' })
      ).rejects.toThrow(/Stop the running daemon/)
    } finally {
      lock.release()
    }

    const sockSeed = seedLegacyDir()
    const insideSock = path.join(sockSeed.fromDir, 'custom.sock')
    writePrivate(
      path.join(sockSeed.fromDir, 'daemon.json'),
      JSON.stringify({ socketPath: insideSock })
    )
    await expect(
      migrateDataDir({
        fromDir: sockSeed.fromDir,
        toDir: path.join(targetParent, 'sock-dst'),
        version: '0.11.1',
      })
    ).rejects.toThrow(/socketPath/)

    if (process.platform !== 'win32') {
      const symFrom = path.join(targetParent, 'sym-from')
      fs.symlinkSync(fromDir, symFrom)
      await expect(
        migrateDataDir({
          fromDir: symFrom,
          toDir: path.join(targetParent, 'sym-dst'),
          version: '0.11.1',
        })
      ).rejects.toThrow(/symlinks rejected/)

      const symLockSeed = seedLegacyDir()
      fs.symlinkSync('/tmp/nope', path.join(symLockSeed.fromDir, 'daemon.lock'))
      await expect(
        migrateDataDir({
          fromDir: symLockSeed.fromDir,
          toDir: path.join(targetParent, 'symlock-dst'),
          version: '0.11.1',
        })
      ).rejects.toThrow(/symlinks rejected/)
    }
  })
})
