import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { FileDigest } from './backupCrypto'
import { hasControlChars } from './cliFlags'
import { isPathInside } from './hostConfig'
import { errorCodeOf } from './lockGuard'

export const BACKUP_MANIFEST_VERSION = 1
export const MAX_BACKUP_METADATA_BYTES = 64 * 1024
export const ALLOWED_BACKUP_PATHS = new Set([
  'openpi.sqlite',
  'daemon.json',
  'ssh_known_hosts',
  'master.key.enc',
])

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i
const SHA256_RE = /^[0-9a-f]{64}$/
const COPY_CHUNK_BYTES = 64 * 1024

export const backupFileEntrySchema = z
  .object({
    path: z.string().min(1),
    sha256: z.string().regex(SHA256_RE),
    bytes: z.number().int().nonnegative(),
  })
  .strict()

export const backupManifestSchema = z
  .object({
    version: z.literal(BACKUP_MANIFEST_VERSION),
    createdAt: z.string().min(1),
    openpiVersion: z.string().min(1),
    includes: z.object({ key: z.boolean() }).strict(),
    keyLocation: z.enum(['in_data_dir', 'external', 'none']),
    files: z.array(backupFileEntrySchema),
  })
  .strict()

export type BackupFileEntry = z.infer<typeof backupFileEntrySchema>
export type BackupManifest = z.infer<typeof backupManifestSchema>
export type BackupKeyLocation = BackupManifest['keyLocation']

export function assertSafeBackupRelPath(relPath: string): void {
  if (!relPath || hasControlChars(relPath)) {
    throw new Error(`Unsafe backup path: ${JSON.stringify(relPath)}`)
  }
  if (relPath.startsWith('/') || relPath.includes('\\') || relPath.includes(':')) {
    throw new Error(`Unsafe backup path: ${relPath}`)
  }
  for (const segment of relPath.split('/')) {
    if (!segment || segment === '.' || segment === '..' || WINDOWS_RESERVED_RE.test(segment)) {
      throw new Error(`Unsafe backup path segment in ${relPath}`)
    }
  }
  if (!ALLOWED_BACKUP_PATHS.has(relPath)) {
    throw new Error(`Disallowed backup file entry: ${relPath}`)
  }
}

export function isInsideDir(targetPath: string, rootDir: string): boolean {
  return path.relative(rootDir, targetPath) !== '' && isPathInside(rootDir, targetPath)
}

/** Resolve symlinks via the nearest existing ancestor so non-existent paths under `/tmp` or `/var` match real paths. */
export function canonicalPath(targetPath: string): string {
  let current = path.resolve(targetPath)
  const suffix: string[] = []
  while (true) {
    try {
      const real = fs.realpathSync.native(current)
      return suffix.length === 0 ? real : path.join(real, ...suffix)
    } catch (err) {
      if (errorCodeOf(err) !== 'ENOENT') return path.resolve(targetPath)
      const parent = path.dirname(current)
      if (parent === current) return path.resolve(targetPath)
      suffix.unshift(path.basename(current))
      current = parent
    }
  }
}

export function isRegularContainedFile(filePath: string, realRoot: string): boolean {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(filePath)
  } catch {
    return false
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return false
  try {
    return isInsideDir(fs.realpathSync.native(filePath), realRoot)
  } catch {
    return false
  }
}

export function readBoundedRegularFile(
  filePath: string,
  realRoot: string,
  maxBytes = MAX_BACKUP_METADATA_BYTES
): Buffer {
  const linkStat = fs.lstatSync(filePath, { bigint: true })
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error(`Refusing non-regular or symlink file: ${filePath}`)
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error(`File changed while opening: ${filePath}`)
    }
    if (!isInsideDir(fs.realpathSync.native(filePath), realRoot)) {
      throw new Error(`File escapes root directory: ${filePath}`)
    }
    if (stat.size > BigInt(maxBytes)) {
      throw new Error(`File exceeds maximum allowed size (${maxBytes} bytes): ${filePath}`)
    }
    const size = Number(stat.size)
    const out = Buffer.allocUnsafe(size)
    let offset = 0
    while (offset < size) {
      const read = fs.readSync(fd, out, offset, size - offset, offset)
      if (read <= 0) break
      offset += read
    }
    return out.subarray(0, offset)
  } finally {
    fs.closeSync(fd)
  }
}

export function readAndValidateManifest(backupDir: string): BackupManifest {
  const resolved = path.resolve(backupDir)
  let dirStat: fs.Stats
  try {
    dirStat = fs.lstatSync(resolved)
  } catch {
    throw new Error(`Backup directory does not exist: ${resolved}`)
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Backup directory must be a regular directory (symlinks rejected): ${resolved}`)
  }
  const realRoot = fs.realpathSync.native(resolved)
  const manifestPath = path.join(resolved, 'manifest.json')
  let raw: unknown
  try {
    raw = JSON.parse(readBoundedRegularFile(manifestPath, realRoot).toString('utf8'))
  } catch (err) {
    throw new Error(`Invalid backup manifest: ${err instanceof Error ? err.message : String(err)}`)
  }
  const parsed = backupManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`Invalid backup manifest: ${parsed.error.issues[0]?.message ?? 'schema error'}`)
  }
  const manifest = parsed.data
  const seen = new Set<string>()
  for (const entry of manifest.files) {
    assertSafeBackupRelPath(entry.path)
    if (seen.has(entry.path)) throw new Error(`Duplicate backup manifest entry: ${entry.path}`)
    seen.add(entry.path)
  }
  if (!seen.has('openpi.sqlite')) {
    throw new Error('Invalid backup manifest: missing openpi.sqlite entry.')
  }
  if (manifest.includes.key && manifest.keyLocation === 'none') {
    throw new Error('Invalid backup manifest: includes.key is true with keyLocation none.')
  }
  if (manifest.includes.key !== seen.has('master.key.enc')) {
    throw new Error('Invalid backup manifest: master.key.enc does not match includes.key.')
  }
  return manifest
}

export function chmodPrivate(filePath: string, mode: number, platform: NodeJS.Platform): void {
  if (platform !== 'win32') fs.chmodSync(filePath, mode)
}

export function copyAndHashRegularFilePrivate(
  srcPath: string,
  dstPath: string,
  platform: NodeJS.Platform
): FileDigest {
  const linkStat = fs.lstatSync(srcPath, { bigint: true })
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error(`Refusing to copy non-regular or symlink file: ${srcPath}`)
  }
  const readFlags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const srcFd = fs.openSync(srcPath, readFlags)
  let dstFd: number | null = null
  try {
    const stat = fs.fstatSync(srcFd, { bigint: true })
    if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error(`Refusing to copy non-regular or replaced file: ${srcPath}`)
    }
    dstFd = fs.openSync(
      dstPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      0o600
    )
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES)
    let bytes = 0
    while (true) {
      const read = fs.readSync(srcFd, buf, 0, buf.length, null)
      if (read <= 0) break
      const chunk = buf.subarray(0, read)
      hash.update(chunk)
      let written = 0
      while (written < read) written += fs.writeSync(dstFd, chunk, written, read - written)
      bytes += read
    }
    if (platform !== 'win32') fs.fchmodSync(dstFd, 0o600)
    return { sha256: hash.digest('hex'), bytes }
  } finally {
    fs.closeSync(srcFd)
    if (dstFd !== null) fs.closeSync(dstFd)
  }
}
