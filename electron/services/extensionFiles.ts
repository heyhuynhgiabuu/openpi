/**
 * extensionFiles.ts — Which files in a directory Pi treats as extension entries.
 *
 * Extracted from customizationHelpers.ts. The rules mirror Pi's own loader, so a
 * file Pi loads but this module skips is a customization the panel never shows.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

/**
 * Entry extensions Pi's loader accepts (`isExtensionFile` in the SDK): `.ts` and
 * `.js`. Missing `.js` here meant an extension Pi loaded stayed invisible in the
 * Customizations panel.
 */
const EXTENSION_ENTRY_EXTENSIONS = new Set(['.ts', '.js'])
const INDEX_ENTRY_NAMES = ['index.ts', 'index.js'] as const
// Match workspaceTrustManifest.ts bounds so untrusted repos cannot OOM or stack-overflow discovery.
const MAX_PACKAGE_JSON_BYTES = 1_048_576
const MAX_MANIFEST_DEPTH = 8

const packageManifestSchema = z.object({
  pi: z
    .object({
      extensions: z.array(z.string()),
    })
    .optional(),
})

export interface CollectExtensionFilesOptions {
  /** When true (configured via settings.json), accept any existing file regardless of extension. */
  explicit?: boolean
}

export function isExtensionEntryFile(filePath: string): boolean {
  return EXTENSION_ENTRY_EXTENSIONS.has(path.extname(filePath))
}

interface DirEntryLike {
  name: string
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}

interface ResolvedEntry {
  name: string
  isFile: boolean
  isDirectory: boolean
}

function isWithinRoot(rootReal: string, candidateReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function safeRealpath(targetPath: string): string | null {
  try {
    return realpathSync(targetPath)
  } catch {
    return null
  }
}

function uniqueSorted(paths: readonly string[]): string[] {
  return [...new Set(paths)].sort((a, b) => a.localeCompare(b))
}

/** Pi follows a symlinked entry; a dangling link contributes nothing. */
function describeEntry(dir: string, entry: DirEntryLike): ResolvedEntry {
  if (!entry.isSymbolicLink()) {
    return { name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() }
  }
  try {
    const stats = statSync(path.join(dir, entry.name))
    return { name: entry.name, isFile: stats.isFile(), isDirectory: stats.isDirectory() }
  } catch {
    return { name: entry.name, isFile: false, isDirectory: false }
  }
}

function findRootIndex(entries: readonly ResolvedEntry[], dir: string): string | null {
  for (const indexName of INDEX_ENTRY_NAMES) {
    if (entries.some((entry) => entry.isFile && entry.name === indexName)) {
      return path.join(dir, indexName)
    }
  }
  return null
}

function findDirIndex(dirPath: string): string | null {
  for (const indexName of INDEX_ENTRY_NAMES) {
    const indexPath = path.join(dirPath, indexName)
    if (existsSync(indexPath)) {
      try {
        if (statSync(indexPath).isFile()) return indexPath
      } catch {
        continue
      }
    }
  }
  return null
}

/**
 * Reads `package.json#pi.extensions` if present and contained within `dir`.
 * Returns `null` when missing/invalid so callers fall back to directory scanning.
 * Returns an array (including `[]`) when the manifest explicitly declares `pi.extensions`.
 */
function readManifestExtensions(
  dir: string,
  visitedDirs: Set<string>,
  depth: number
): string[] | null {
  if (depth > MAX_MANIFEST_DEPTH) return []
  const pkgPath = path.join(dir, 'package.json')
  if (!existsSync(pkgPath)) return null

  const rootReal = safeRealpath(dir)
  const pkgReal = safeRealpath(pkgPath)
  if (!rootReal || !pkgReal || !isWithinRoot(rootReal, pkgReal)) return null

  let pkgStats: ReturnType<typeof statSync>
  try {
    pkgStats = statSync(pkgReal)
  } catch {
    return null
  }
  if (!pkgStats.isFile() || pkgStats.size > MAX_PACKAGE_JSON_BYTES) return []

  let rawJson: unknown
  try {
    rawJson = JSON.parse(readFileSync(pkgReal, 'utf-8'))
  } catch {
    return null
  }
  const parsed = packageManifestSchema.safeParse(rawJson)
  if (!parsed.success || parsed.data.pi?.extensions === undefined) return null

  const collected: string[] = []
  for (const rawEntry of parsed.data.pi.extensions) {
    if (!rawEntry || !rawEntry.trim() || rawEntry.includes('\0') || path.isAbsolute(rawEntry)) {
      continue
    }
    const candidate = path.resolve(dir, rawEntry)
    const candidateReal = safeRealpath(candidate)
    if (!candidateReal || !isWithinRoot(rootReal, candidateReal)) continue

    let stats: ReturnType<typeof statSync>
    try {
      stats = statSync(candidateReal)
    } catch {
      continue
    }
    if (stats.isFile()) {
      collected.push(candidate)
    } else if (stats.isDirectory()) {
      collected.push(...collectDirectory(candidate, visitedDirs, rootReal, depth + 1))
    }
  }

  return uniqueSorted(collected)
}

function selectEntriesWithVisited(
  entries: readonly ResolvedEntry[],
  dir: string,
  visitedDirs: Set<string>,
  confinementRoot: string | null,
  depth: number
): string[] {
  const rootIndex = findRootIndex(entries, dir)
  if (rootIndex) {
    if (confinementRoot) {
      const rootIndexReal = safeRealpath(rootIndex)
      if (!rootIndexReal || !isWithinRoot(confinementRoot, rootIndexReal)) return []
    }
    return [rootIndex]
  }

  const files: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const entryPath = path.join(dir, entry.name)
    const entryReal = confinementRoot || entry.isDirectory ? safeRealpath(entryPath) : null
    if (confinementRoot && (!entryReal || !isWithinRoot(confinementRoot, entryReal))) continue
    if (entry.isFile && isExtensionEntryFile(entryPath)) {
      files.push(entryPath)
      continue
    }
    if (entry.isDirectory) {
      if (!entryReal || visitedDirs.has(entryReal)) continue
      visitedDirs.add(entryReal)
      const manifestEntries = readManifestExtensions(entryPath, visitedDirs, depth + 1)
      if (manifestEntries !== null) {
        files.push(...manifestEntries)
        continue
      }
      const indexPath = findDirIndex(entryPath)
      if (indexPath) {
        if (confinementRoot) {
          const indexReal = safeRealpath(indexPath)
          if (!indexReal || !isWithinRoot(confinementRoot, indexReal)) continue
        }
        files.push(indexPath)
      }
    }
  }

  return uniqueSorted(files)
}

function collectDirectory(
  dirPath: string,
  visitedDirs: Set<string>,
  confinementRoot: string | null,
  depth: number
): string[] {
  if (depth > MAX_MANIFEST_DEPTH) return []
  const dirReal = safeRealpath(dirPath)
  if (!dirReal || visitedDirs.has(dirReal)) return []
  visitedDirs.add(dirReal)

  const manifestEntries = readManifestExtensions(dirPath, visitedDirs, depth)
  if (manifestEntries !== null) return manifestEntries

  let entries: ResolvedEntry[]
  try {
    entries = readdirSync(dirPath, { withFileTypes: true }).map((entry) =>
      describeEntry(dirPath, entry)
    )
  } catch {
    return []
  }

  return selectEntriesWithVisited(entries, dirPath, visitedDirs, confinementRoot, depth)
}

/**
 * The entry files a directory contributes, sorted for a stable listing: a root
 * `index.ts`/`index.js` suppresses siblings; otherwise every visible `*.ts`/`*.js`
 * file, plus manifest entries or `index.ts`/`index.js` inside each subdirectory.
 * Takes the listing as data so the ordering is testable.
 */
export function selectExtensionEntries(entries: readonly ResolvedEntry[], dir: string): string[] {
  const visitedDirs = new Set<string>()
  const dirReal = safeRealpath(dir)
  if (dirReal) visitedDirs.add(dirReal)
  return selectEntriesWithVisited(entries, dir, visitedDirs, null, 0)
}

export function collectExtensionFiles(
  targetPath: string,
  options?: CollectExtensionFilesOptions
): string[] {
  const resolvedPath = path.resolve(targetPath)
  let stats: ReturnType<typeof statSync>
  try {
    stats = statSync(resolvedPath)
  } catch {
    // A broken symlink or a path removed mid-scan must not break the inventory.
    return []
  }
  if (stats.isFile()) {
    if (options?.explicit === true || isExtensionEntryFile(resolvedPath)) return [resolvedPath]
    return []
  }
  if (!stats.isDirectory()) return []

  return collectDirectory(resolvedPath, new Set<string>(), null, 0)
}
