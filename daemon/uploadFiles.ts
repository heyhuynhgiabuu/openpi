import fs from 'node:fs'
import path from 'node:path'
import type { PromptImage } from '../src/lib/ipc'

export function detectImageMagicMime(header: Uint8Array): PromptImage['mimeType'] | null {
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    header.length >= 6 &&
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38 &&
    (header[4] === 0x37 || header[4] === 0x39) &&
    header[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export function unlinkQuietly(filePath: string): void {
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Already removed.
  }
}

export function clearDirectoryEntries(dirPath: string): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const child = path.join(dirPath, entry.name)
    try {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        fs.rmSync(child, { recursive: true, force: true })
      } else {
        fs.unlinkSync(child)
      }
    } catch {
      // Best-effort cleanup of staging directory contents.
    }
  }
}

export function ensureStagingDir(dirPath: string): void {
  let stat: fs.Stats | null = null
  try {
    stat = fs.lstatSync(dirPath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new Error(`Refusing to use non-directory or symlinked upload dir: ${dirPath}`)
  }
  if (!stat) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(dirPath, 0o700)
  }
}
