import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  classifyStorageError,
  handleStartupFailure,
  isDiskFullError,
  isSqliteCorruptionError,
  quarantineSqliteFiles,
  SqliteIntegrityCheckError,
} from '../electron/services/sqliteErrors'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'

const dirs: string[] = []

function makeTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-sqlite-durability-'))
  dirs.push(dir)
  return path.join(dir, 'openpi.sqlite')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('unifiedDb startup durability & sqliteErrors', () => {
  it('quarantines corrupt DB header plus -wal/-shm/-journal sidecars together on recoverOnCorrupt', async () => {
    const dbNoRecover = makeTempDbPath()
    fs.writeFileSync(dbNoRecover, 'NOT A VALID SQLITE DATABASE HEADER')
    // Default (recoverOnCorrupt: false) must throw WITHOUT quarantining.
    await expect(openUnifiedDatabase(dbNoRecover)).rejects.toThrow()
    expect(fs.existsSync(dbNoRecover)).toBe(true)
    expect(fs.readdirSync(path.dirname(dbNoRecover)).some((f) => f.includes('.corrupt-'))).toBe(
      false
    )

    const dbPath = makeTempDbPath()
    fs.writeFileSync(dbPath, 'NOT A VALID SQLITE DATABASE HEADER')
    fs.writeFileSync(`${dbPath}-wal`, 'stale wal bytes')
    fs.writeFileSync(`${dbPath}-shm`, 'stale shm bytes')
    fs.writeFileSync(`${dbPath}-journal`, 'stale journal bytes')

    const warnings: string[] = []
    const unified = await openUnifiedDatabase(dbPath, {
      recoverOnCorrupt: true,
      onWarn: (msg) => warnings.push(msg),
    })
    try {
      expect(unified.recoveredFromCorruptPath).toContain('.corrupt-')
      expect(warnings).toHaveLength(1)
      const base = unified.recoveredFromCorruptPath ?? ''
      expect(fs.existsSync(base)).toBe(true)
      // Verify the fresh DB is healthy and accepts queries without stale WAL interference.
      const row = await unified.db.get<{ ok: number }>('select 1 as ok')
      expect(row?.ok).toBe(1)
    } finally {
      await unified.close()
    }
  })

  it('catches corrupted B-tree page via PRAGMA quick_check(1) before migrations and recovers cleanly', async () => {
    const dbPath = makeTempDbPath()
    const seed = await openNodeSqliteDatabase(dbPath)
    await seed.exec(
      'PRAGMA journal_mode = DELETE; CREATE TABLE t(id INTEGER PRIMARY KEY, body TEXT);'
    )
    await seed.transaction(async (tx) => {
      const body = 'z'.repeat(500)
      for (let i = 0; i < 40; i += 1) {
        await tx.run('INSERT INTO t(body) VALUES (?)', body)
      }
    })
    await seed.close()

    // Corrupt page 2 (leaves valid SQLite header on page 1 so openNodeSqliteDatabase succeeds).
    const raw = fs.readFileSync(dbPath)
    raw.fill(0xff, 4096, 8192)
    fs.writeFileSync(dbPath, raw)

    await expect(openUnifiedDatabase(dbPath)).rejects.toBeInstanceOf(SqliteIntegrityCheckError)

    const unified = await openUnifiedDatabase(dbPath, { recoverOnCorrupt: true })
    try {
      expect(unified.recoveredFromCorruptPath).toContain('.corrupt-')
      const row = await unified.db.get<{ ok: number }>('select 1 as ok')
      expect(row?.ok).toBe(1)
    } finally {
      await unified.close()
    }
  }, 15_000)

  it('never classifies busy, disk-full, I/O, or permission errors as corruption', () => {
    const nonCorrupt = [
      Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5 }),
      Object.assign(new Error('database table is locked'), {
        code: 'ERR_SQLITE_ERROR',
        errcode: 6,
      }),
      Object.assign(new Error('readonly database'), { code: 'ERR_SQLITE_ERROR', errcode: 8 }),
      Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10 }),
      Object.assign(new Error('database or disk is full'), {
        code: 'ERR_SQLITE_ERROR',
        errcode: 13,
      }),
      Object.assign(new Error('unable to open database file'), {
        code: 'ERR_SQLITE_ERROR',
        errcode: 14,
      }),
      Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
      Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' }),
    ]
    for (const err of nonCorrupt) {
      expect(isSqliteCorruptionError(err)).toBe(false)
    }

    expect(
      isSqliteCorruptionError(
        Object.assign(new Error('file is not a database'), {
          code: 'ERR_SQLITE_ERROR',
          errcode: 26,
        })
      )
    ).toBe(true)
    expect(
      isSqliteCorruptionError(
        Object.assign(new Error('database disk image is malformed'), {
          code: 'ERR_SQLITE_ERROR',
          errcode: 11,
        })
      )
    ).toBe(true)
    expect(isSqliteCorruptionError(new SqliteIntegrityCheckError('bad page'))).toBe(true)
  })

  it('classifies disk-full, busy, and permission errors into actionable startup dialogs', () => {
    const enospc = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    expect(isDiskFullError(enospc)).toBe(true)
    expect(classifyStorageError(enospc).kind).toBe('disk_full')
    expect(classifyStorageError(enospc).title).toContain('Disk Full')

    const sqliteFull = Object.assign(new Error('database or disk is full'), {
      code: 'ERR_SQLITE_ERROR',
      errcode: 13,
    })
    expect(isDiskFullError(sqliteFull)).toBe(true)
    expect(classifyStorageError(sqliteFull).kind).toBe('disk_full')

    const busy = Object.assign(new Error('database is locked'), {
      code: 'ERR_SQLITE_ERROR',
      errcode: 5,
    })
    expect(classifyStorageError(busy).kind).toBe('busy')

    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    expect(classifyStorageError(eacces).kind).toBe('permission')

    const showErrorBox = vi.fn()
    const exit = vi.fn()
    handleStartupFailure(enospc, showErrorBox, exit)
    expect(showErrorBox).toHaveBeenCalledWith(
      expect.stringContaining('Disk Full'),
      expect.stringContaining('Free up disk space')
    )
    expect(exit).toHaveBeenCalledWith(1)

    // Direct atomic quarantine test: verifies all 4 SQLite sidecars move with matching timestamp.
    const directPath = makeTempDbPath()
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.writeFileSync(`${directPath}${suffix}`, `data${suffix}`)
    }
    const moved = quarantineSqliteFiles(directPath, 1_700_000_000_000)
    expect(moved).toContain('.corrupt-')
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      expect(fs.existsSync(`${directPath}${suffix}`)).toBe(false)
      expect(fs.existsSync(`${moved}${suffix}`)).toBe(true)
    }
    expect(quarantineSqliteFiles(':memory:')).toBeNull()

    // Partial rename failure rolls back already-moved files instead of leaving DB split from sidecars.
    const rollbackPath = makeTempDbPath()
    fs.writeFileSync(rollbackPath, 'primary')
    fs.writeFileSync(`${rollbackPath}-wal`, 'wal')
    let calls = 0
    expect(() =>
      quarantineSqliteFiles(rollbackPath, 1_700_000_000_000, (src, dst) => {
        calls += 1
        if (calls === 2) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        fs.renameSync(src, dst)
      })
    ).toThrow('EBUSY')
    expect(fs.existsSync(rollbackPath)).toBe(true)
    expect(fs.existsSync(`${rollbackPath}-wal`)).toBe(true)
    expect(fs.readdirSync(path.dirname(rollbackPath)).some((f) => f.includes('.corrupt-'))).toBe(
      false
    )
  })
})
