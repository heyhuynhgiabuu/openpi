import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { backup as NodeSqliteBackup, DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import {
  canonicalPath,
  chmodPrivate,
  copyAndHashRegularFilePrivate,
  isInsideDir,
  isRegularContainedFile,
} from './backupManifest'
import { readDaemonConfig, writeDaemonConfig, type DaemonConfig } from './daemonConfig'
import { knownProtectedDataRoots } from './hostConfig'
import { readMasterKeyFile } from './keyFile'
import { acquireDaemonLock, daemonLockPath, inspectDaemonLock } from './lock'
import { errorCodeOf } from './lockGuard'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite` with `DatabaseSync` and `backup`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync, backup: sqliteBackup } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
  backup: typeof NodeSqliteBackup
}

export interface MigrateDataDirOptions {
  readonly fromDir: string
  readonly toDir: string
  readonly dryRun?: boolean
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly version: string
}

export interface MigrateResult {
  readonly dryRun: boolean
  readonly fromDir: string
  readonly toDir: string
  readonly files: readonly string[]
  readonly keyFileRewritten: boolean
  readonly rewrittenKeyFile: string | null
  readonly warnings: readonly string[]
}

function assertNonExistingTarget(toDir: string): void {
  try {
    fs.lstatSync(toDir)
    throw new Error(`Migration target already exists: ${toDir}`)
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
}

function verifySqliteQuickCheck(dbPath: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('PRAGMA quick_check(1)').get()
    const checkVal = row && typeof row === 'object' ? Object.values(row)[0] : undefined
    if (checkVal !== 'ok') {
      throw new Error(`Migrated SQLite integrity check failed: ${String(checkVal)}`)
    }
  } finally {
    db.close()
  }
}

function assertSafeSourceLock(fromDir: string): void {
  const lockPath = daemonLockPath(fromDir)
  try {
    const lockStat = fs.lstatSync(lockPath)
    if (lockStat.isSymbolicLink() || !lockStat.isFile()) {
      throw new Error(`Source daemon.lock must be a regular file (symlinks rejected): ${lockPath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  const lock = inspectDaemonLock(fromDir)
  if (lock.status === 'live') {
    throw new Error(
      `Stop the running daemon using ${fromDir} (PID ${lock.info.pid}) before migrating.`
    )
  }
}

function ensurePrivateParentDirs(targetFile: string, rootDir: string, platform: NodeJS.Platform) {
  const relParent = path.relative(rootDir, path.dirname(targetFile))
  if (!relParent || relParent === '.') return
  let cur = rootDir
  for (const part of relParent.split(path.sep)) {
    if (!part || part === '.' || part === '..') continue
    cur = path.join(cur, part)
    if (!fs.existsSync(cur)) fs.mkdirSync(cur, { mode: 0o700 })
    chmodPrivate(cur, 0o700, platform)
  }
}

function relInside(realRoot: string, targetPath: string): string {
  const rel = path.relative(realRoot, fs.realpathSync.native(targetPath))
  const escapes = !rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`)
  if (escapes || path.isAbsolute(rel)) {
    throw new Error(`Refusing unsafe relative path outside source directory: ${targetPath}`)
  }
  return rel
}

function isUnderKnownProtectedRoot(
  realFrom: string,
  toDir: string,
  options: MigrateDataDirOptions
): boolean {
  return knownProtectedDataRoots(toDir, options).some((root) => {
    const canonical = canonicalPath(root)
    return realFrom === canonical || isInsideDir(realFrom, canonical)
  })
}

export async function migrateDataDir(options: MigrateDataDirOptions): Promise<MigrateResult> {
  const fromDir = path.resolve(options.fromDir)
  const toDir = path.resolve(options.toDir)
  const platform = options.platform ?? process.platform

  let fromStat: fs.Stats
  try {
    fromStat = fs.lstatSync(fromDir)
  } catch {
    throw new Error(`Source data directory does not exist: ${fromDir}`)
  }
  if (fromStat.isSymbolicLink() || !fromStat.isDirectory()) {
    throw new Error(
      `Source data directory must be a regular directory (symlinks rejected): ${fromDir}`
    )
  }
  const realFrom = fs.realpathSync.native(fromDir)

  assertNonExistingTarget(toDir)
  const canonicalTo = canonicalPath(toDir)
  if (
    canonicalTo === realFrom ||
    isInsideDir(canonicalTo, realFrom) ||
    isInsideDir(realFrom, canonicalTo)
  ) {
    throw new Error('Source and target data directories must not overlap.')
  }

  assertSafeSourceLock(fromDir)
  const srcDbPath = path.join(fromDir, 'openpi.sqlite')
  if (!isRegularContainedFile(srcDbPath, realFrom)) {
    throw new Error(`Source database not found or not a regular file: ${srcDbPath}`)
  }

  const parsedConfig: DaemonConfig | null = readDaemonConfig(fromDir, { platform })
  const warnings: string[] = []
  const files: string[] = ['openpi.sqlite']
  let rewrittenKeyFile: string | null = null
  let inTreeKeyPlan: { readonly src: string; readonly rel: string } | null = null
  let nextConfig: DaemonConfig | null = parsedConfig ? { ...parsedConfig } : null

  if (parsedConfig?.socketPath) {
    const canonicalSocket = canonicalPath(parsedConfig.socketPath)
    if (canonicalSocket === realFrom || isInsideDir(canonicalSocket, realFrom)) {
      throw new Error(
        `daemon.json socketPath (${parsedConfig.socketPath}) points inside ${fromDir}. Update or unset socketPath before migrating.`
      )
    }
  }
  if (parsedConfig?.webDir && isInsideDir(canonicalPath(parsedConfig.webDir), realFrom)) {
    warnings.push(
      `daemon.json webDir (${parsedConfig.webDir}) points inside source dir; update it after migration if needed.`
    )
  }
  if (parsedConfig?.keyFile) {
    const canonicalKey = canonicalPath(parsedConfig.keyFile)
    if (canonicalKey === realFrom || isInsideDir(canonicalKey, realFrom)) {
      if (!isRegularContainedFile(parsedConfig.keyFile, realFrom)) {
        throw new Error(
          `daemon.json keyFile (${parsedConfig.keyFile}) must be a regular file inside ${fromDir}.`
        )
      }
      readMasterKeyFile(parsedConfig.keyFile, { platform }).fill(0)
      const relKeyPath = relInside(realFrom, parsedConfig.keyFile)
      inTreeKeyPlan = { src: parsedConfig.keyFile, rel: relKeyPath }
      rewrittenKeyFile = path.join(toDir, relKeyPath)
      nextConfig = { ...(nextConfig ?? {}), keyFile: rewrittenKeyFile }
      files.push(relKeyPath.split(path.sep).join('/'))
    } else {
      warnings.push(
        `External daemon.json keyFile (${parsedConfig.keyFile}) stays at its existing path.`
      )
    }
  }

  const defaultMasterKey = path.join(fromDir, 'master.key')
  const sameKeyName = (a: string, b: string): boolean =>
    platform === 'darwin' || platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  const copyDefaultMasterKey =
    isRegularContainedFile(defaultMasterKey, realFrom) &&
    !(inTreeKeyPlan && sameKeyName(inTreeKeyPlan.rel, 'master.key'))
  if (copyDefaultMasterKey) {
    readMasterKeyFile(defaultMasterKey, { platform }).fill(0)
    files.push('master.key')
  }
  const srcKnownHosts = path.join(fromDir, 'ssh_known_hosts')
  const copyKnownHosts = isRegularContainedFile(srcKnownHosts, realFrom)
  if (copyKnownHosts) files.push('ssh_known_hosts')
  if (parsedConfig) files.push('daemon.json')
  if (!isUnderKnownProtectedRoot(realFrom, toDir, options)) {
    warnings.push(
      `Untouched rollback copy at ${realFrom} contains credentials/master.key outside Coca's default hard-protected roots; archive or remove it once verified.`
    )
  }

  const summary = {
    fromDir: realFrom,
    toDir,
    files: [...new Set(files)].sort(),
    keyFileRewritten: rewrittenKeyFile !== null,
    rewrittenKeyFile,
    warnings,
  }
  if (options.dryRun === true) return { dryRun: true, ...summary }

  const lock = acquireDaemonLock(fromDir, { version: options.version })
  const stageDir = path.join(
    path.dirname(toDir),
    `.${path.basename(toDir)}.migrate-${randomBytes(6).toString('hex')}`
  )
  let stageCreated = false
  try {
    fs.mkdirSync(path.dirname(toDir), { recursive: true, mode: 0o700 })
    fs.mkdirSync(stageDir, { mode: 0o700 })
    stageCreated = true
    chmodPrivate(stageDir, 0o700, platform)

    if (!isRegularContainedFile(srcDbPath, realFrom)) {
      throw new Error(`Source database not found or not a regular file: ${srcDbPath}`)
    }
    const stageDbPath = path.join(stageDir, 'openpi.sqlite')
    const db = new DatabaseSync(srcDbPath, { readOnly: true, timeout: 5_000 })
    try {
      await sqliteBackup(db, stageDbPath)
    } finally {
      db.close()
    }
    chmodPrivate(stageDbPath, 0o600, platform)
    verifySqliteQuickCheck(stageDbPath)

    if (inTreeKeyPlan) {
      const dstKey = path.join(stageDir, inTreeKeyPlan.rel)
      ensurePrivateParentDirs(dstKey, stageDir, platform)
      copyAndHashRegularFilePrivate(inTreeKeyPlan.src, dstKey, platform)
    }
    if (copyDefaultMasterKey) {
      copyAndHashRegularFilePrivate(defaultMasterKey, path.join(stageDir, 'master.key'), platform)
    }
    if (copyKnownHosts) {
      copyAndHashRegularFilePrivate(srcKnownHosts, path.join(stageDir, 'ssh_known_hosts'), platform)
    }
    if (nextConfig) writeDaemonConfig(stageDir, nextConfig, { platform })

    assertNonExistingTarget(toDir)
    fs.renameSync(stageDir, toDir)
    stageCreated = false
    return { dryRun: false, ...summary }
  } finally {
    if (stageCreated) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup of failed staging directory.
      }
    }
    lock.release()
  }
}
