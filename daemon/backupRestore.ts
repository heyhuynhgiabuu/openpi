import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { assertBackupPassphrase, decryptKeyMaterial } from './backupCrypto'
import {
  assertSafeBackupRelPath,
  canonicalPath,
  chmodPrivate,
  copyAndHashRegularFilePrivate,
  isInsideDir,
  isRegularContainedFile,
  MAX_BACKUP_METADATA_BYTES,
  readAndValidateManifest,
  readBoundedRegularFile,
} from './backupManifest'
import { readDaemonConfig } from './daemonConfig'
import { acquireDaemonLock, DAEMON_LOCK_FILENAME, readDaemonLock } from './lock'
import { errorCodeOf } from './lockGuard'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite` with `DatabaseSync`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

export interface RestoreBackupOptions {
  readonly backupDir: string
  readonly targetDir: string
  readonly force?: boolean
  readonly skipKey?: boolean
  readonly passphrase?: string
  readonly platform?: NodeJS.Platform
  readonly version: string
  readonly now?: () => number
  readonly rename?: (from: string, to: string) => void
}

export interface RestoreResult {
  readonly targetDir: string
  readonly restoredFiles: number
  readonly restoredKey: boolean
  readonly preRestoreDir?: string
  readonly notices: readonly string[]
}

export function formatKeyFileFixCmd(
  restoredKeyPath: string,
  targetDir: string,
  platform: NodeJS.Platform
): string {
  const quoteArg = (val: string): string => {
    if (platform !== 'win32') return `'${val.replaceAll("'", "'\\''")}'`
    return `"${val.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
  }
  return `openpi config set keyFile ${quoteArg(restoredKeyPath)} --data-dir ${quoteArg(targetDir)}`
}

function verifySqliteQuickCheck(dbPath: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('PRAGMA quick_check(1)').get()
    const value = row ? Object.values(row)[0] : undefined
    if (value !== 'ok') {
      throw new Error(`Snapshot SQLite integrity check failed: ${String(value)}`)
    }
  } finally {
    db.close()
  }
}

export async function restoreBackup(options: RestoreBackupOptions): Promise<RestoreResult> {
  const backupDir = path.resolve(options.backupDir)
  const targetDir = path.resolve(options.targetDir)
  const platform = options.platform ?? process.platform
  const force = options.force === true
  const skipKey = options.skipKey === true
  const now = options.now ?? Date.now
  const rename = options.rename ?? fs.renameSync

  const manifest = readAndValidateManifest(backupDir)
  const backupRealRoot = fs.realpathSync.native(backupDir)
  const canonicalTarget = canonicalPath(targetDir)
  if (
    canonicalTarget === backupRealRoot ||
    isInsideDir(backupRealRoot, canonicalTarget) ||
    isInsideDir(canonicalTarget, backupRealRoot)
  ) {
    throw new Error('Restore target directory cannot overlap the backup directory.')
  }
  let targetExisted = false
  try {
    const st = fs.lstatSync(targetDir)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(
        `Target data directory must be a regular directory (symlinks rejected): ${targetDir}`
      )
    }
    targetExisted = true
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }

  // Read and verify encrypted key digest on the exact bytes loaded into memory before touching targetDir.
  let decryptedKey: Buffer | null = null
  const keyEntry = manifest.files.find((f) => f.path === 'master.key.enc')
  if (manifest.includes.key && !skipKey && keyEntry) {
    const encBytes = readBoundedRegularFile(
      path.join(backupDir, 'master.key.enc'),
      backupRealRoot,
      MAX_BACKUP_METADATA_BYTES
    )
    const encSha = createHash('sha256').update(encBytes).digest('hex')
    if (encBytes.length !== keyEntry.bytes || encSha !== keyEntry.sha256) {
      throw new Error('Backup integrity check failed for master.key.enc (SHA-256 mismatch).')
    }
    decryptedKey = decryptKeyMaterial(
      encBytes.toString('utf8'),
      assertBackupPassphrase(options.passphrase)
    )
  }

  const targetParent = path.dirname(targetDir)
  const stageDir = path.join(
    targetParent,
    `.${path.basename(targetDir)}.restoring-${randomBytes(6).toString('hex')}`
  )
  let lock: ReturnType<typeof acquireDaemonLock> | null = null
  let stageCreated = false
  let swapped = false
  try {
    fs.mkdirSync(targetParent, { recursive: true, mode: 0o700 })
    lock = acquireDaemonLock(targetDir, { version: options.version })
    const ignoreNames = new Set([DAEMON_LOCK_FILENAME, `${DAEMON_LOCK_FILENAME}.recover`])
    const existingEntries = fs.readdirSync(targetDir).filter((name) => !ignoreNames.has(name))
    if (existingEntries.length > 0 && !force) {
      throw new Error(
        `Target data directory is not empty: ${targetDir}. Pass --force to move it aside before restoring.`
      )
    }

    fs.mkdirSync(stageDir, { mode: 0o700 })
    stageCreated = true
    chmodPrivate(stageDir, 0o700, platform)

    // Stream-copy each file into stageDir while verifying its manifest SHA-256 on the exact copied bytes.
    let restoredFiles = 0
    for (const entry of manifest.files) {
      if (entry.path === 'master.key.enc') continue
      assertSafeBackupRelPath(entry.path)
      const src = path.join(backupDir, entry.path)
      if (!isRegularContainedFile(src, backupRealRoot)) {
        throw new Error(`Backup file missing or invalid: ${entry.path}`)
      }
      const digest = copyAndHashRegularFilePrivate(src, path.join(stageDir, entry.path), platform)
      if (digest.bytes !== entry.bytes || digest.sha256 !== entry.sha256) {
        throw new Error(`Backup integrity check failed for ${entry.path} (SHA-256 mismatch).`)
      }
      restoredFiles += 1
    }
    // Check SQLite integrity on the isolated staged copy so a rogue -wal in backupDir cannot fool quick_check.
    verifySqliteQuickCheck(path.join(stageDir, 'openpi.sqlite'))

    if (decryptedKey) {
      const keyDst = path.join(stageDir, 'master.key')
      fs.writeFileSync(keyDst, `${decryptedKey.toString('hex')}\n`, { flag: 'wx', mode: 0o600 })
      chmodPrivate(keyDst, 0o600, platform)
      restoredFiles += 1
    }

    // Build notices from staged daemon.json before swapping so stale keyFile paths are always surfaced.
    const notices: string[] = []
    if (!decryptedKey) {
      notices.push(
        'Master key was not restored; encrypted credential stores remain locked until a key is configured.'
      )
    } else {
      const restoredKeyPath = path.join(targetDir, 'master.key')
      const fixCmd = formatKeyFileFixCmd(restoredKeyPath, targetDir, platform)
      const stagedCfg = readDaemonConfig(stageDir, { platform })
      if (
        stagedCfg?.keyFile &&
        canonicalPath(stagedCfg.keyFile) !== canonicalPath(restoredKeyPath)
      ) {
        notices.push(
          `daemon.json:keyFile still points to ${stagedCfg.keyFile}; restored key is at ${restoredKeyPath}. Update with: ${fixCmd}`
        )
      } else if (!stagedCfg?.keyFile) {
        notices.push(
          `Master key restored to ${restoredKeyPath}, but daemon.json does not set keyFile. Run: ${fixCmd} (or set OPENPI_KEY_FILE) before starting the daemon.`
        )
      }
    }

    // Hold lock across --force rename; for empty target, re-verify lock-only and rmdirSync (fails closed if non-empty).
    let preRestoreDir: string | undefined
    const lockId = lock.info.instanceId
    if (existingEntries.length > 0) {
      const stamp = new Date(now())
        .toISOString()
        .replaceAll(':', '-')
        .replace(/\.\d+Z$/, 'Z')
      preRestoreDir = path.join(
        targetParent,
        `${path.basename(targetDir)}.pre-restore-${stamp}-${randomBytes(3).toString('hex')}`
      )
      rename(targetDir, preRestoreDir)
    } else {
      const recheck = fs.readdirSync(targetDir).filter((name) => !ignoreNames.has(name))
      if (recheck.length > 0) {
        throw new Error(`Target data directory became non-empty during restore: ${targetDir}`)
      }
      lock.release()
      lock = null
      fs.rmdirSync(targetDir)
    }
    try {
      rename(stageDir, targetDir)
      swapped = true
      stageCreated = false
      if (lock) {
        lock.release()
        lock = null
      }
    } catch (swapErr) {
      if (preRestoreDir && fs.existsSync(preRestoreDir)) {
        if (!fs.existsSync(targetDir)) {
          try {
            rename(preRestoreDir, targetDir)
          } catch (rollErr) {
            const sMsg = swapErr instanceof Error ? swapErr.message : String(swapErr)
            const rMsg = rollErr instanceof Error ? rollErr.message : String(rollErr)
            throw new Error(
              `Restore swap failed (${sMsg}) and rollback failed (${rMsg}). Previous data preserved at: ${preRestoreDir}`
            )
          }
        } else {
          const sMsg = swapErr instanceof Error ? swapErr.message : String(swapErr)
          throw new Error(
            `Restore swap failed (${sMsg}); target was recreated concurrently. Previous data preserved at: ${preRestoreDir}`
          )
        }
      }
      throw swapErr
    }
    // Remove our moved lockfile only AFTER swap succeeds so an unlink error can never strand targetDir missing.
    if (preRestoreDir) {
      try {
        const movedLock = readDaemonLock(preRestoreDir)
        if (movedLock?.instanceId === lockId) {
          fs.rmSync(path.join(preRestoreDir, DAEMON_LOCK_FILENAME), { force: true })
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        notices.push(`Could not remove moved daemon.lock in ${preRestoreDir}: ${detail}`)
      }
    }

    if (preRestoreDir) notices.push(`Previous data directory moved to: ${preRestoreDir}`)
    const result: RestoreResult = {
      targetDir,
      restoredFiles,
      restoredKey: decryptedKey !== null,
      notices,
    }
    return preRestoreDir ? { ...result, preRestoreDir } : result
  } catch (err) {
    if (lock) {
      lock.release()
      lock = null
    }
    if (!targetExisted && !swapped && fs.existsSync(targetDir)) {
      if (fs.readdirSync(targetDir).length === 0)
        fs.rmSync(targetDir, { recursive: true, force: true })
    }
    if (stageCreated) fs.rmSync(stageDir, { recursive: true, force: true })
    throw err
  } finally {
    if (decryptedKey) decryptedKey.fill(0)
    if (lock) lock.release()
  }
}
