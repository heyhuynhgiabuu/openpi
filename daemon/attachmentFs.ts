import fs from 'node:fs'
import path from 'node:path'
import { ATTACHMENT_ID_RE } from '../src/lib/ipc/attachments'

export const CONV_DIR_RE = /^conv-([1-9]\d*)$/
export const TEMP_UPLOAD_PREFIX = '.tmp-'

const CANONICAL_MIME_EXT = new Map<string, string>([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['application/pdf', '.pdf'],
  ['audio/mpeg', '.mp3'],
  ['audio/mp3', '.mp3'],
  ['audio/wav', '.wav'],
  ['audio/x-wav', '.wav'],
  ['audio/ogg', '.ogg'],
  ['audio/flac', '.flac'],
  ['audio/mp4', '.m4a'],
  ['audio/webm', '.webm'],
  ['video/mp4', '.mp4'],
  ['video/quicktime', '.mov'],
  ['video/webm', '.webm'],
  ['application/zip', '.zip'],
  ['application/x-zip-compressed', '.zip'],
  ['application/gzip', '.gz'],
  ['application/x-gzip', '.gz'],
  ['application/json', '.json'],
  ['text/csv', '.csv'],
  ['text/tab-separated-values', '.tsv'],
  ['text/markdown', '.md'],
  ['application/xml', '.xml'],
  ['text/xml', '.xml'],
  ['application/yaml', '.yaml'],
  ['text/yaml', '.yaml'],
  ['application/x-yaml', '.yaml'],
])

export const EXT_MIME_MAP = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.pdf', 'application/pdf'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.flac', 'audio/flac'],
  ['.m4a', 'audio/mp4'],
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
  ['.zip', 'application/zip'],
  ['.gz', 'application/gzip'],
  ['.json', 'application/json'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.md', 'text/markdown'],
  ['.xml', 'application/xml'],
  ['.yaml', 'application/yaml'],
  ['.yml', 'application/yaml'],
])

const ACCEPTABLE_EXTS_BY_MIME = new Map<string, ReadonlySet<string>>([
  ['image/jpeg', new Set(['.jpg', '.jpeg'])],
  ['application/yaml', new Set(['.yaml', '.yml'])],
  ['text/yaml', new Set(['.yaml', '.yml'])],
  ['application/x-yaml', new Set(['.yaml', '.yml'])],
])

export function sanitizeAttachmentBaseName(rawName: string, validatedMime?: string): string {
  const base = path.basename(rawName.trim()).replace(/[.\s]+$/, '')
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+/, '')
    .replace(/\.+$/, '')
  const mime = validatedMime?.split(';')[0]?.trim().toLowerCase() ?? ''
  const canonicalExt = mime ? CANONICAL_MIME_EXT.get(mime) : undefined
  const rawExtCandidate = path.extname(cleaned).toLowerCase()
  const rawExt = rawExtCandidate.length <= 16 ? rawExtCandidate : ''
  const acceptable = ACCEPTABLE_EXTS_BY_MIME.get(mime)
  const textSpoofsMappedExt = mime === 'text/plain' && rawExt !== '' && EXT_MIME_MAP.has(rawExt)
  const needsCanonical =
    Boolean(canonicalExt) && canonicalExt !== rawExt && !(acceptable?.has(rawExt) ?? false)
  let finalExt = textSpoofsMappedExt ? '.txt' : needsCanonical ? (canonicalExt ?? '') : rawExt
  const preserveFullName = textSpoofsMappedExt || needsCanonical
  const stemRaw = preserveFullName
    ? cleaned
    : rawExt && cleaned.length > rawExt.length
      ? cleaned.slice(0, -rawExt.length)
      : cleaned
  const clampStem = (ext: string): string => {
    const maxStem = Math.max(1, 80 - ext.length)
    return (stemRaw.slice(0, maxStem).replace(/[._-]+$/, '') || 'file').slice(0, maxStem)
  }
  let stem = clampStem(finalExt)
  if (!finalExt && path.extname(stem) !== '') {
    finalExt = '.txt'
    stem = clampStem(finalExt)
  }
  return finalExt ? `${stem}${finalExt}` : stem
}

export function assertSafeAttachmentDir(dirPath: string): fs.Stats | null {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(dirPath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Refusing unsafe attachment directory: ${dirPath}`)
  }
  return stat
}

export function sumAttachmentDirectory(dirPath: string): { files: number; bytes: number } {
  if (!assertSafeAttachmentDir(dirPath)) return { files: 0, bytes: 0 }
  let files = 0
  let bytes = 0
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile() || !ATTACHMENT_ID_RE.test(entry.name)) continue
    try {
      const st = fs.lstatSync(path.join(dirPath, entry.name))
      if (!st.isSymbolicLink() && st.isFile()) {
        files += 1
        bytes += st.size
      }
    } catch {
      // Ignore concurrently removed entries.
    }
  }
  return { files, bytes }
}

export function sweepAttachmentRoot(
  rootDir: string,
  activeConvIds: ReadonlySet<number>,
  activeTempPaths: ReadonlySet<string>,
  unlinkQuietly: (filePath: string) => void
): number {
  if (!assertSafeAttachmentDir(rootDir)) return 0
  let removed = 0
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    const match = CONV_DIR_RE.exec(entry.name)
    if (!match) continue
    const convDir = path.join(rootDir, entry.name)
    if (activeConvIds.has(Number(match[1]))) {
      try {
        for (const f of fs.readdirSync(convDir, { withFileTypes: true })) {
          const full = path.join(convDir, f.name)
          if (
            !f.isSymbolicLink() &&
            f.isFile() &&
            f.name.startsWith(TEMP_UPLOAD_PREFIX) &&
            !activeTempPaths.has(full)
          ) {
            unlinkQuietly(full)
          }
        }
      } catch {
        // Best-effort sweep per conversation directory.
      }
      continue
    }
    try {
      fs.rmSync(convDir, { recursive: true, force: true })
      removed += 1
    } catch {
      // Best-effort orphan cleanup outside SQLite transaction.
    }
  }
  return removed
}
