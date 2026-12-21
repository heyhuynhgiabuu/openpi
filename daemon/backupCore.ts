import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { backup as NodeSqliteBackup, DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { assertBackupPassphrase, encryptKeyMaterial, sha256File } from './backupCrypto'
import {
  BACKUP_MANIFEST_VERSION,
  canonicalPath,
  chmodPrivate,
  copyAndHashRegularFilePrivate,
  isInsideDir,
  isRegularContainedFile,
  type BackupFileEntry,
  type BackupKeyLocation,
  type BackupManifest,
} from './backupManifest'
import { readDaemonConfig, type DaemonConfig } from './daemonConfig'
import { parseMasterKeyMaterial, readMasterKeyFile } from './keyFile'
import { acquireDaemonLock } from './lock'
import { errorCodeOf } from './lockGuard'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.16 ships `node:sqlite` with `DatabaseSync` and `backup`; createRequire avoids Vite 8 static bundling errors on Node 22.19.
const { DatabaseSync, backup: sqliteBackup } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
  backup: typeof NodeSqliteBackup
}

const OPTIONAL_CONFIG_FILES = ['daemon.json', 'ssh_known_hosts'] as const

export interface CreateBackupOptions {
  readonly dataDir: string
  readonly destDir: string
  readonly includeKey?: boolean
  readonly passphrase?: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly version: string
  readonly now?: () => number
}

export interface BackupResult {
  readonly destDir: string
  readonly manifest: BackupManifest
}

type ResolvedBackupKey =
  | { readonly kind: 'file'; readonly filePath: string; readonly location: BackupKeyLocation }
  | { readonly kind: 'env'; readonly location: 'external' }
  | { readonly kind: 'none'; readonly location: 'none' }

function resolveBackupKeySource(
  dataDir: string,
  realDataRoot: string,
  env: NodeJS.ProcessEnv,
  config: DaemonConfig | null
): ResolvedBackupKey {
  const classifyFile = (filePath: string): BackupKeyLocation =>
    isInsideDir(canonicalPath(filePath), realDataRoot) ? 'in_data_dir' : 'external'
  const envKeyFile = env.OPENPI_KEY_FILE?.trim()
  if (envKeyFile) return { kind: 'file', filePath: envKeyFile, location: classifyFile(envKeyFile) }
  const credsDir = env.CREDENTIALS_DIRECTORY?.trim()
  if (credsDir) {
    const candidate = path.join(credsDir, 'openpi-master-key')
    try {
      fs.lstatSync(candidate)
      return { kind: 'file', filePath: candidate, location: classifyFile(candidate) }
    } catch (err) {
      if (errorCodeOf(err) !== 'ENOENT') {
        return { kind: 'file', filePath: candidate, location: classifyFile(candidate) }
      }
    }
  }
  if (config?.keyFile) {
    return { kind: 'file', filePath: config.keyFile, location: classifyFile(config.keyFile) }
  }
  if (env.OPENPI_MASTER_KEY?.trim()) return { kind: 'env', location: 'external' }
  const defaultKey = path.join(dataDir, 'master.key')
  if (isRegularContainedFile(defaultKey, realDataRoot)) {
    return { kind: 'file', filePath: defaultKey, location: 'in_data_dir' }
  }
  return { kind: 'none', location: 'none' }
}

export async function createBackup(options: CreateBackupOptions): Promise<BackupResult> {
  const dataDir = path.resolve(options.dataDir)
  const destDir = path.resolve(options.destDir)
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const includeKey = options.includeKey === true
  const now = options.now ?? Date.now

  let dataStat: fs.Stats
  try {
    dataStat = fs.lstatSync(dataDir)
  } catch {
    throw new Error(`Data directory does not exist: ${dataDir}`)
  }
  if (dataStat.isSymbolicLink() || !dataStat.isDirectory()) {
    throw new Error(`Data directory must be a regular directory (symlinks rejected): ${dataDir}`)
  }
  try {
    fs.lstatSync(destDir)
    throw new Error(`Backup destination already exists: ${destDir}`)
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  const realDataRoot = fs.realpathSync.native(dataDir)
  const canonicalDest = canonicalPath(destDir)
  if (canonicalDest === realDataRoot || isInsideDir(canonicalDest, realDataRoot)) {
    throw new Error('Backup destination must be outside the OpenPi data directory.')
  }
  const passphrase = includeKey ? assertBackupPassphrase(options.passphrase) : undefined

  const lock = acquireDaemonLock(dataDir, { version: options.version })
  const stageDir = path.join(
    path.dirname(destDir),
    `.${path.basename(destDir)}.staging-${randomBytes(6).toString('hex')}`
  )
  let stageCreated = false
  try {
    const srcDbPath = path.join(dataDir, 'openpi.sqlite')
    if (!isRegularContainedFile(srcDbPath, realDataRoot)) {
      throw new Error(`OpenPi database not found at ${srcDbPath}`)
    }
    const parsedConfig = readDaemonConfig(dataDir, { platform })
    const keySource = resolveBackupKeySource(dataDir, realDataRoot, env, parsedConfig)
    if (includeKey && keySource.kind === 'none') {
      throw new Error('Cannot use --include-key: no master key is configured or present.')
    }

    fs.mkdirSync(path.dirname(destDir), { recursive: true, mode: 0o700 })
    fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 })
    stageCreated = true
    chmodPrivate(stageDir, 0o700, platform)

    const stagedFiles: string[] = []
    const stageDbPath = path.join(stageDir, 'openpi.sqlite')
    const db = new DatabaseSync(srcDbPath, { readOnly: true, timeout: 5_000 })
    try {
      await sqliteBackup(db, stageDbPath)
    } finally {
      db.close()
    }
    chmodPrivate(stageDbPath, 0o600, platform)
    stagedFiles.push('openpi.sqlite')

    for (const fileName of OPTIONAL_CONFIG_FILES) {
      const src = path.join(dataDir, fileName)
      if (!isRegularContainedFile(src, realDataRoot)) continue
      copyAndHashRegularFilePrivate(src, path.join(stageDir, fileName), platform)
      stagedFiles.push(fileName)
    }

    if (includeKey && passphrase !== undefined) {
      const envMasterKey = env.OPENPI_MASTER_KEY
      delete env.OPENPI_MASTER_KEY
      const keyBuf =
        keySource.kind === 'file'
          ? readMasterKeyFile(keySource.filePath, { platform })
          : parseMasterKeyMaterial((envMasterKey ?? '').trim())
      try {
        const envelope = encryptKeyMaterial(keyBuf, passphrase)
        const encPath = path.join(stageDir, 'master.key.enc')
        fs.writeFileSync(encPath, `${JSON.stringify(envelope, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o600,
        })
        chmodPrivate(encPath, 0o600, platform)
        stagedFiles.push('master.key.enc')
      } finally {
        keyBuf.fill(0)
      }
    }

    stagedFiles.sort()
    const files: BackupFileEntry[] = stagedFiles.map((relPath) => ({
      path: relPath,
      ...sha256File(path.join(stageDir, relPath)),
    }))
    const manifest: BackupManifest = {
      version: BACKUP_MANIFEST_VERSION,
      createdAt: new Date(now()).toISOString(),
      openpiVersion: options.version,
      includes: { key: includeKey },
      keyLocation: keySource.location,
      files,
    }
    const manifestPath = path.join(stageDir, 'manifest.json')
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    chmodPrivate(manifestPath, 0o600, platform)

    fs.renameSync(stageDir, destDir)
    stageCreated = false
    return { destDir, manifest }
  } catch (err) {
    if (stageCreated) fs.rmSync(stageDir, { recursive: true, force: true })
    throw err
  } finally {
    lock.release()
  }
}
