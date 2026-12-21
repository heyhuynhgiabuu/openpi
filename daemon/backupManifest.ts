import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { hasControlChars } from './cliFlags'

export const BACKUP_MANIFEST_VERSION = 1
export const ALLOWED_BACKUP_PATHS = new Set([
  'openpi.sqlite',
  'daemon.json',
  'ssh_known_hosts',
  'master.key.enc',
])

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i
const SHA256_RE = /^[0-9a-f]{64}$/

export const backupFileEntrySchema = z.object({
  path: z.string().min(1),
  sha256: z.string().regex(SHA256_RE),
  bytes: z.number().int().nonnegative(),
})

export const backupManifestSchema = z.object({
  version: z.literal(BACKUP_MANIFEST_VERSION),
  createdAt: z.string().min(1),
  openpiVersion: z.string().min(1),
  includes: z.object({
    key: z.boolean(),
  }),
  keyLocation: z.enum(['in_data_dir', 'external', 'none']),
  files: z.array(backupFileEntrySchema),
})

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
  const rel = path.relative(rootDir, targetPath)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function canonicalPath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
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
  let realFile: string
  try {
    realFile = fs.realpathSync.native(filePath)
  } catch {
    return false
  }
  return isInsideDir(realFile, realRoot)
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
  if (!isRegularContainedFile(manifestPath, realRoot)) {
    throw new Error(`Backup manifest not found or invalid at ${manifestPath}`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    throw new Error(
      `Invalid backup manifest JSON: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const parsed = backupManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`Invalid backup manifest: ${parsed.error.issues[0]?.message ?? 'schema error'}`)
  }
  const manifest = parsed.data
  const seen = new Set<string>()
  for (const entry of manifest.files) {
    assertSafeBackupRelPath(entry.path)
    if (seen.has(entry.path)) {
      throw new Error(`Duplicate backup manifest entry: ${entry.path}`)
    }
    seen.add(entry.path)
  }
  if (!seen.has('openpi.sqlite')) {
    throw new Error('Invalid backup manifest: missing openpi.sqlite entry.')
  }
  if (manifest.includes.key && !seen.has('master.key.enc')) {
    throw new Error('Invalid backup manifest: includes.key is true but master.key.enc is missing.')
  }
  if (!manifest.includes.key && seen.has('master.key.enc')) {
    throw new Error('Invalid backup manifest: master.key.enc present while includes.key is false.')
  }
  return manifest
}

export function chmodPrivate(filePath: string, mode: number, platform: NodeJS.Platform): void {
  if (platform !== 'win32') fs.chmodSync(filePath, mode)
}

export function copyRegularFilePrivate(
  srcPath: string,
  dstPath: string,
  platform: NodeJS.Platform
): void {
  const readFlags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(srcPath, readFlags)
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`Refusing to copy non-regular file: ${srcPath}`)
    fs.writeFileSync(dstPath, fs.readFileSync(fd), { flag: 'wx', mode: 0o600 })
    chmodPrivate(dstPath, 0o600, platform)
  } finally {
    fs.closeSync(fd)
  }
}
