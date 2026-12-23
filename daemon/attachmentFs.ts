import fs from 'node:fs'
import path from 'node:path'

export const CONV_DIR_RE = /^conv-([1-9]\d*)$/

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
    if (entry.isSymbolicLink() || !entry.isFile()) continue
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
