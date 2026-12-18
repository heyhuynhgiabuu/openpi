import fs from 'node:fs'
import { z } from 'zod'

const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6
const SQLITE_READONLY = 8
const SQLITE_IOERR = 10
const SQLITE_CORRUPT = 11
const SQLITE_FULL = 13
const SQLITE_CANTOPEN = 14
const SQLITE_NOTADB = 26

const NON_CORRUPT_ERRCODES = new Set([
  SQLITE_BUSY,
  SQLITE_LOCKED,
  SQLITE_READONLY,
  SQLITE_IOERR,
  SQLITE_FULL,
  SQLITE_CANTOPEN,
])

const NON_CORRUPT_NODE_CODES = new Set(['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EROFS'])
const SIDECAR_SUFFIXES = ['', '-wal', '-shm', '-journal'] as const

const rawErrorFieldsSchema = z
  .object({
    code: z.string().optional(),
    errcode: z.number().optional(),
    errstr: z.string().optional(),
    message: z.string().optional(),
    cause: z.unknown().optional(),
  })
  .passthrough()

export type SqliteErrorKind = 'corrupt' | 'disk_full' | 'busy' | 'permission' | 'other'

export interface ClassifiedStorageError {
  kind: SqliteErrorKind
  title: string
  message: string
}

export class SqliteIntegrityCheckError extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = 'SqliteIntegrityCheckError'
  }
}

interface ExtractedErrorChain {
  isIntegrityError: boolean
  codes: string[]
  primaryErrcodes: number[]
  messages: string[]
}

function extractErrorChain(error: unknown): ExtractedErrorChain {
  const result: ExtractedErrorChain = {
    isIntegrityError: false,
    codes: [],
    primaryErrcodes: [],
    messages: [],
  }
  let current: unknown = error
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof SqliteIntegrityCheckError) result.isIntegrityError = true
    const parsed = rawErrorFieldsSchema.safeParse(current)
    if (!parsed.success) break
    if (parsed.data.code) result.codes.push(parsed.data.code)
    if (parsed.data.errcode !== undefined && Number.isInteger(parsed.data.errcode)) {
      result.primaryErrcodes.push(parsed.data.errcode & 0xff)
    }
    if (parsed.data.message) result.messages.push(parsed.data.message)
    if (parsed.data.errstr) result.messages.push(parsed.data.errstr)
    current = parsed.data.cause
  }
  return result
}

/**
 * Positive-allowlist corruption check: returns true ONLY for SQLite corruption (`SQLITE_CORRUPT`,
 * `SQLITE_NOTADB`) or explicit `PRAGMA quick_check` failure. Never returns true for lock/busy,
 * disk-full (`ENOSPC`/`SQLITE_FULL`), I/O, or permission errors.
 */
export function isSqliteCorruptionError(error: unknown): boolean {
  const chain = extractErrorChain(error)
  if (chain.isIntegrityError) return true
  if (chain.codes.some((c) => NON_CORRUPT_NODE_CODES.has(c))) return false
  if (chain.primaryErrcodes.some((c) => NON_CORRUPT_ERRCODES.has(c))) return false
  return chain.primaryErrcodes.some((c) => c === SQLITE_CORRUPT || c === SQLITE_NOTADB)
}

export function isDiskFullError(error: unknown): boolean {
  const chain = extractErrorChain(error)
  if (chain.codes.includes('ENOSPC') || chain.codes.includes('EDQUOT')) return true
  if (chain.primaryErrcodes.includes(SQLITE_FULL)) return true
  return chain.messages.some((m) => /database or disk is full|no space left on device/i.test(m))
}

export function classifyStorageError(error: unknown): ClassifiedStorageError {
  const chain = extractErrorChain(error)
  const detail = chain.messages[0] ?? (error instanceof Error ? error.message : String(error))

  if (isDiskFullError(error)) {
    return {
      kind: 'disk_full',
      title: 'Disk Full — OpenPi Cannot Start',
      message: `Your disk is full and OpenPi cannot write to openpi.sqlite.\n\nFree up disk space and reopen OpenPi.\n\nDetails: ${detail}`,
    }
  }
  if (
    chain.primaryErrcodes.includes(SQLITE_BUSY) ||
    chain.primaryErrcodes.includes(SQLITE_LOCKED)
  ) {
    return {
      kind: 'busy',
      title: 'Database Locked — OpenPi Cannot Start',
      message: `openpi.sqlite is currently locked by another process.\n\nClose any other OpenPi window or process accessing the database and try again.\n\nDetails: ${detail}`,
    }
  }
  if (
    chain.codes.some((c) => c === 'EACCES' || c === 'EPERM' || c === 'EROFS') ||
    chain.primaryErrcodes.includes(SQLITE_READONLY) ||
    chain.primaryErrcodes.includes(SQLITE_CANTOPEN)
  ) {
    return {
      kind: 'permission',
      title: 'Database Permission Error',
      message: `OpenPi does not have read/write permission to open its local database.\n\nCheck folder permissions on the OpenPi application data directory.\n\nDetails: ${detail}`,
    }
  }
  if (isSqliteCorruptionError(error)) {
    return {
      kind: 'corrupt',
      title: 'Local Database Corrupted',
      message: `OpenPi detected corruption in openpi.sqlite and could not recover automatically.\n\nDetails: ${detail}`,
    }
  }
  return {
    kind: 'other',
    title: 'OpenPi Failed to Start',
    message: `OpenPi encountered an unexpected error during startup.\n\nDetails: ${detail}`,
  }
}

/**
 * Atomically rename `dbPath` and all SQLite sidecars (`-wal`, `-shm`, `-journal`) together
 * with a shared `.corrupt-<timestamp>` suffix so orphaned WAL frames cannot corrupt the fresh DB.
 */
export function quarantineSqliteFiles(
  dbPath: string,
  now = Date.now(),
  renameFn: (src: string, dst: string) => void = fs.renameSync
): string | null {
  if (!dbPath || dbPath === ':memory:') return null
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  const moved: Array<{ src: string; dst: string }> = []
  try {
    for (const suffix of SIDECAR_SUFFIXES) {
      const src = `${dbPath}${suffix}`
      if (!fs.existsSync(src)) continue
      const dst = `${dbPath}.corrupt-${stamp}${suffix}`
      renameFn(src, dst)
      moved.push({ src, dst })
    }
  } catch (error) {
    for (let i = moved.length - 1; i >= 0; i -= 1) {
      try {
        renameFn(moved[i].dst, moved[i].src)
      } catch {
        // Best-effort rollback of already-moved files before rethrowing original error.
      }
    }
    throw error
  }
  return moved[0]?.dst ?? null
}

export function handleStartupFailure(
  error: unknown,
  showErrorBox: (title: string, content: string) => void,
  exit: (code: number) => void
): void {
  const classified = classifyStorageError(error)
  showErrorBox(classified.title, classified.message)
  exit(1)
}

export function notifyCorruptRecovery(
  backupPath: string | null | undefined,
  showWarning: (opts: {
    type: 'warning'
    title: string
    message: string
    detail: string
  }) => Promise<unknown> | void
): void {
  if (!backupPath || process.env.OPENPI_E2E_DURABLE === '1') return
  void showWarning({
    type: 'warning',
    title: 'Recovered From Corrupted Local Database',
    message: 'OpenPi detected corruption in openpi.sqlite and initialized a clean database.',
    detail: `Your previous database files were preserved without deletion at:\n${backupPath}`,
  })
}
