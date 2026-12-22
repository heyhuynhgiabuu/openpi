import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const MAX_CHANGELOG_BYTES = 2 * 1024 * 1024

export function readChangelogFromPaths(candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    try {
      const stat = fs.lstatSync(candidate)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CHANGELOG_BYTES) continue
      return fs.readFileSync(candidate, 'utf8')
    } catch {
      // Try next candidate path.
    }
  }
  return null
}

export function readHeadlessChangelog(baseDir: string = MODULE_DIR): string | null {
  const candidates = [
    path.join(baseDir, 'CHANGELOG.md'),
    path.join(baseDir, '..', 'CHANGELOG.md'),
    path.join(baseDir, '..', '..', 'CHANGELOG.md'),
  ]
  return readChangelogFromPaths(candidates)
}
