import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
  type Dirent,
} from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

export type TrustConfigKind = 'mcp' | 'settings' | 'agents' | 'extensions'

export interface TrustConfigItem {
  kind: TrustConfigKind
  label: string
}

export interface WorkspaceTrustManifest {
  version: 1
  hashes: Partial<Record<TrustConfigKind, string>>
  summaryItems: TrustConfigItem[]
}

export interface TrustManifestVerification {
  valid: boolean
  changedKinds: TrustConfigKind[]
  summaryItems: TrustConfigItem[]
}

const TRUST_KINDS: readonly TrustConfigKind[] = ['mcp', 'settings', 'agents', 'extensions']
const MAX_MANIFEST_FILES = 256
const MAX_MANIFEST_DEPTH = 8
const MAX_FILE_HASH_BYTES = 1_048_576
const MAX_TOTAL_HASH_BYTES = 4_194_304

type BoundedReadResult =
  | { kind: 'bytes'; data: Buffer }
  | { kind: 'oversized'; size: number; mtimeMs: number }
  | { kind: 'unavailable' }

interface CollectedEntry {
  rel: string
  externalSymlink: boolean
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return target
  }
}

function isWithinDir(targetReal: string, rootReal: string): boolean {
  const rel = path.relative(rootReal, targetReal)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function formatExternalSymlinkToken(full: string): string {
  let linkTarget = ''
  try {
    linkTarget = readlinkSync(full)
  } catch {
    linkTarget = '<unreadable>'
  }
  try {
    const st = statSync(full)
    const real = safeRealpath(full)
    return `<ext-symlink:${linkTarget}|${real}|${st.size}|${Math.trunc(st.mtimeMs)}|${Math.trunc(st.ctimeMs)}|${st.ino}>`
  } catch {
    return `<symlink:${linkTarget}>`
  }
}

function readBoundedBytes(filePath: string, maxBytes: number): BoundedReadResult {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return { kind: 'unavailable' }
    if (st.size > maxBytes || maxBytes <= 0) {
      return { kind: 'oversized', size: st.size, mtimeMs: Math.trunc(st.mtimeMs) }
    }
    const fd = openSync(filePath, 'r')
    try {
      const cap = Math.min(maxBytes, Math.max(st.size, 0)) + 1
      const buf = Buffer.allocUnsafe(cap)
      let offset = 0
      while (offset < cap) {
        const n = readSync(fd, buf, offset, cap - offset, offset)
        if (n <= 0) break
        offset += n
      }
      if (offset > maxBytes || offset === cap) {
        return { kind: 'oversized', size: offset, mtimeMs: Math.trunc(st.mtimeMs) }
      }
      return { kind: 'bytes', data: buf.subarray(0, offset) }
    } finally {
      closeSync(fd)
    }
  } catch {
    return { kind: 'unavailable' }
  }
}

function hashSingleFile(filePath: string, workspaceReal: string): string | null {
  try {
    if (
      lstatSync(filePath).isSymbolicLink() &&
      !isWithinDir(safeRealpath(filePath), workspaceReal)
    ) {
      return createHash('sha256').update(formatExternalSymlinkToken(filePath)).digest('hex')
    }
    const read = readBoundedBytes(filePath, MAX_FILE_HASH_BYTES)
    if (read.kind === 'unavailable') return null
    const payload =
      read.kind === 'oversized' ? `<oversized:${read.size}:${read.mtimeMs}>` : read.data
    return createHash('sha256').update(payload).digest('hex')
  } catch {
    return null
  }
}

function collectFilesSorted(
  dir: string,
  workspaceReal: string,
  filter?: (rel: string) => boolean
): { entries: CollectedEntry[]; truncated: boolean } {
  const dirReal = safeRealpath(dir)
  if (!isWithinDir(dirReal, workspaceReal)) {
    return { entries: [{ rel: '.', externalSymlink: true }], truncated: false }
  }
  const out: CollectedEntry[] = []
  let truncated = false
  const visitedDirs = new Set<string>([dirReal])
  const descend = (full: string, rel: string, real: string, depth: number): void => {
    if (visitedDirs.has(real)) return
    visitedDirs.add(real)
    walk(full, rel, depth + 1)
  }
  const walk = (current: string, prefix: string, depth: number): void => {
    if (depth > MAX_MANIFEST_DEPTH || out.length >= MAX_MANIFEST_FILES) {
      truncated = true
      return
    }
    let entries: Dirent[]
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    const sorted = [...entries].sort((a, b) => String(a.name).localeCompare(String(b.name)))
    for (const entry of sorted) {
      if (out.length >= MAX_MANIFEST_FILES) {
        truncated = true
        return
      }
      const name = String(entry.name)
      const rel = prefix ? `${prefix}/${name}` : name
      const full = path.join(current, name)
      const matches = !filter || filter(rel)
      if (entry.isSymbolicLink()) {
        const real = safeRealpath(full)
        try {
          const st = statSync(full)
          if (!isWithinDir(real, workspaceReal)) {
            // Never walk or read content outside the workspace (prevents ~/ or /proc/kcore DoS).
            if (st.isDirectory() || matches) out.push({ rel, externalSymlink: true })
          } else if (st.isDirectory()) {
            descend(full, rel, real, depth)
          } else if (st.isFile() && matches) {
            out.push({ rel, externalSymlink: false })
          }
        } catch {
          if (matches) out.push({ rel, externalSymlink: true })
        }
      } else if (entry.isDirectory()) {
        descend(full, rel, safeRealpath(full), depth)
      } else if (entry.isFile() && matches) {
        out.push({ rel, externalSymlink: false })
      }
    }
  }
  walk(dir, '', 0)
  return { entries: out, truncated }
}

function hashDirectory(
  dir: string,
  workspaceReal: string,
  filter?: (rel: string) => boolean
): { hash: string; files: string[] } | null {
  if (!existsSync(dir)) return null
  const { entries, truncated } = collectFilesSorted(dir, workspaceReal, filter)
  if (entries.length === 0 && !truncated) return null
  const h = createHash('sha256')
  let remainingBytes = MAX_TOTAL_HASH_BYTES
  for (const item of entries) {
    const full = item.rel === '.' ? dir : path.join(dir, item.rel)
    if (item.externalSymlink) {
      h.update(item.rel).update('\0').update(formatExternalSymlinkToken(full)).update('\0')
      continue
    }
    const limit = Math.min(MAX_FILE_HASH_BYTES, remainingBytes)
    const read = readBoundedBytes(full, limit)
    if (read.kind === 'bytes') {
      remainingBytes -= read.data.length
      h.update(item.rel).update('\0').update(read.data).update('\0')
    } else if (read.kind === 'oversized') {
      h.update(item.rel).update(`\0<oversized:${read.size}:${read.mtimeMs}>\0`)
    } else {
      h.update(item.rel).update('\0<unreadable>\0')
    }
  }
  if (truncated) h.update('\0<truncated>\0')
  const files = entries.length > 0 ? entries.map((e) => e.rel) : ['<truncated>']
  return { hash: h.digest('hex'), files }
}

/**
 * Compute a deterministic SHA-256 manifest of executable project config inside `<cwd>/.pi/`:
 * `.pi/mcp.json`, `.pi/settings.json`, `.pi/agents/*.md`, and `.pi/extensions/**`.
 */
export function computeWorkspaceTrustManifest(cwd: string): WorkspaceTrustManifest {
  const hashes: Partial<Record<TrustConfigKind, string>> = {}
  const summaryItems: TrustConfigItem[] = []
  const workspaceReal = safeRealpath(cwd)
  const piDir = path.join(workspaceReal, '.pi')

  const addFile = (kind: 'mcp' | 'settings', file: string, label: string): void => {
    const hash = hashSingleFile(path.join(piDir, file), workspaceReal)
    if (!hash) return
    hashes[kind] = hash
    summaryItems.push({ kind, label })
  }
  const addDir = (kind: 'agents' | 'extensions', sub: string, filter?: (r: string) => boolean) => {
    const res = hashDirectory(path.join(piDir, sub), workspaceReal, filter)
    if (!res) return
    hashes[kind] = res.hash
    for (const rel of res.files) summaryItems.push({ kind, label: `.pi/${sub}/${rel}` })
  }

  addFile('mcp', 'mcp.json', '.pi/mcp.json (project MCP servers)')
  addFile('settings', 'settings.json', '.pi/settings.json (project Pi settings)')
  addDir('agents', 'agents', (rel) => rel.endsWith('.md'))
  addDir('extensions', 'extensions')
  return { version: 1, hashes, summaryItems }
}

export function serializeTrustManifest(manifest: WorkspaceTrustManifest): string {
  return JSON.stringify({ version: manifest.version, hashes: manifest.hashes })
}

const storedTrustManifestSchema = z.object({
  version: z.literal(1),
  hashes: z.object({
    mcp: z.string().min(1).optional(),
    settings: z.string().min(1).optional(),
    agents: z.string().min(1).optional(),
    extensions: z.string().min(1).optional(),
  }),
})

function parseStoredHashes(raw: string | null): Partial<Record<TrustConfigKind, string>> | null {
  if (!raw) return null
  try {
    const parsed = storedTrustManifestSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data.hashes : null
  } catch {
    return null
  }
}

/**
 * Verify that the on-disk executable config in `cwd` matches the stored manifest hash.
 * Legacy rows (`storedJson === null`) stay valid when no executable config exists on disk,
 * and require one-time re-approval if `.pi/mcp.json`, `.pi/agents/`, `.pi/settings.json`,
 * or `.pi/extensions/` exist.
 */
export function verifyWorkspaceTrustManifest(
  storedJson: string | null,
  cwd: string
): TrustManifestVerification {
  const current = computeWorkspaceTrustManifest(cwd)
  const stored = parseStoredHashes(storedJson)
  const changedKinds: TrustConfigKind[] = []
  for (const kind of TRUST_KINDS) {
    const next = current.hashes[kind]
    // Removing a previously trusted config file does not expand trust; adding or editing does.
    if (next !== undefined && next !== stored?.[kind]) changedKinds.push(kind)
  }
  return { valid: changedKinds.length === 0, changedKinds, summaryItems: current.summaryItems }
}
