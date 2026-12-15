import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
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
  /** Non-empty when executable config hit size/count/depth limits or an external/dangling symlink. */
  incompleteReasons: string[]
  untrustableKinds: TrustConfigKind[]
}

export interface TrustManifestVerification {
  valid: boolean
  changedKinds: TrustConfigKind[]
  summaryItems: TrustConfigItem[]
  incompleteReasons: string[]
}

const TRUST_KINDS: readonly TrustConfigKind[] = ['mcp', 'settings', 'agents', 'extensions']
const MAX_MANIFEST_FILES = 256
const MAX_MANIFEST_DEPTH = 8
const MAX_FILE_HASH_BYTES = 1_048_576
const MAX_TOTAL_HASH_BYTES = 4_194_304

type BoundedReadResult = { kind: 'bytes'; data: Buffer } | { kind: 'oversized' | 'unavailable' }

interface CollectedEntry {
  rel: string
  blockedReason?: string
}

const isWithinDir = (targetReal: string, rootReal: string): boolean => {
  const rel = path.relative(rootReal, targetReal)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function readBoundedBytes(filePath: string, maxBytes: number): BoundedReadResult {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return { kind: 'unavailable' }
    if (st.size > maxBytes || maxBytes <= 0) return { kind: 'oversized' }
    const fd = fs.openSync(filePath, 'r')
    try {
      const cap = Math.min(maxBytes, Math.max(st.size, 0)) + 1
      const buf = Buffer.allocUnsafe(cap)
      let offset = 0
      while (offset < cap) {
        const n = fs.readSync(fd, buf, offset, cap - offset, offset)
        if (n <= 0) break
        offset += n
      }
      return offset > maxBytes || offset === cap
        ? { kind: 'oversized' }
        : { kind: 'bytes', data: buf.subarray(0, offset) }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return { kind: 'unavailable' }
  }
}

function checkBoundary(filePath: string, workspaceReal: string, label: string) {
  try {
    const st = fs.statSync(filePath)
    const real = fs.realpathSync(filePath)
    const blocked = isWithinDir(real, workspaceReal)
      ? null
      : `${label} resolves outside the workspace`
    return { blocked, isDir: st.isDirectory(), dangling: false, real }
  } catch {
    return {
      blocked: `${label} is a dangling or unreadable symlink`,
      isDir: false,
      dangling: true,
      real: '',
    }
  }
}

function hashSingleFile(filePath: string, workspaceReal: string, label: string) {
  try {
    fs.lstatSync(filePath)
  } catch {
    return { hash: null, present: false as const }
  }
  const bound = checkBoundary(filePath, workspaceReal, label)
  if (bound.blocked) return { hash: null, present: true as const, incompleteReason: bound.blocked }
  const read = readBoundedBytes(filePath, MAX_FILE_HASH_BYTES)
  if (read.kind === 'bytes') {
    return { hash: createHash('sha256').update(read.data).digest('hex'), present: true as const }
  }
  const reason =
    read.kind === 'oversized' ? `${label} exceeds 1 MiB limit` : `${label} is unreadable`
  return { hash: null, present: true as const, incompleteReason: reason }
}

function collectFilesSorted(
  dir: string,
  workspaceReal: string,
  labelPrefix: string,
  filter?: (rel: string) => boolean
) {
  const dirBound = checkBoundary(dir, workspaceReal, labelPrefix)
  if (dirBound.blocked) {
    return {
      entries: [{ rel: '.', blockedReason: dirBound.blocked }] as CollectedEntry[],
      truncated: false,
    }
  }
  const out: CollectedEntry[] = []
  let truncated = false
  const visited = new Set<string>([dirBound.real])
  const descend = (full: string, rel: string, real: string, depth: number): void => {
    if (visited.has(real)) return
    visited.add(real)
    walk(full, rel, depth + 1)
  }
  const walk = (current: string, prefix: string, depth: number): void => {
    if (depth > MAX_MANIFEST_DEPTH || out.length >= MAX_MANIFEST_FILES) {
      truncated = true
      return
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      const targetLabel = prefix ? `${labelPrefix}/${prefix}` : labelPrefix
      out.push({ rel: prefix || '.', blockedReason: `${targetLabel} is unreadable` })
      return
    }
    entries.sort((a, b) => String(a.name).localeCompare(String(b.name)))
    for (const entry of entries) {
      if (out.length >= MAX_MANIFEST_FILES) {
        truncated = true
        return
      }
      const name = String(entry.name)
      const rel = prefix ? `${prefix}/${name}` : name
      const full = path.join(current, name)
      const matches = !filter || filter(rel)
      if (entry.isSymbolicLink()) {
        const s = checkBoundary(full, workspaceReal, `${labelPrefix}/${rel}`)
        if (s.blocked && (s.isDir || s.dangling || matches))
          out.push({ rel, blockedReason: s.blocked })
        else if (!s.blocked && s.isDir) descend(full, rel, s.real, depth)
        else if (!s.blocked && matches) out.push({ rel })
      } else if (entry.isDirectory()) {
        const d = checkBoundary(full, workspaceReal, `${labelPrefix}/${rel}`)
        if (d.blocked) out.push({ rel, blockedReason: d.blocked })
        else descend(full, rel, d.real, depth)
      } else if (entry.isFile() && matches) out.push({ rel })
    }
  }
  walk(dir, '', 0)
  return { entries: out, truncated }
}

function hashDirectory(
  dir: string,
  workspaceReal: string,
  labelPrefix: string,
  filter?: (rel: string) => boolean
) {
  try {
    const lst = fs.lstatSync(dir)
    if (!lst.isSymbolicLink() && !lst.isDirectory()) return null
    if (lst.isSymbolicLink()) {
      const b = checkBoundary(dir, workspaceReal, labelPrefix)
      if (b.blocked) return { hash: null, files: ['.'], incompleteReasons: [b.blocked] }
      if (!b.isDir) return null
    }
  } catch {
    return null
  }
  const { entries, truncated } = collectFilesSorted(dir, workspaceReal, labelPrefix, filter)
  if (entries.length === 0 && !truncated) return null
  const h = createHash('sha256')
  const incompleteReasons: string[] = []
  let remainingBytes = MAX_TOTAL_HASH_BYTES
  for (const item of entries) {
    if (item.blockedReason) {
      incompleteReasons.push(item.blockedReason)
      continue
    }
    const read = readBoundedBytes(
      item.rel === '.' ? dir : path.join(dir, item.rel),
      Math.min(MAX_FILE_HASH_BYTES, remainingBytes)
    )
    if (read.kind === 'bytes') {
      remainingBytes -= read.data.length
      h.update(item.rel).update('\0').update(read.data).update('\0')
    } else {
      const why = read.kind === 'oversized' ? 'exceeds trust manifest size budget' : 'unreadable'
      incompleteReasons.push(`${labelPrefix}/${item.rel} ${why}`)
    }
  }
  if (truncated) incompleteReasons.push(`${labelPrefix} exceeds manifest file/depth limit`)
  const files = entries.length > 0 ? entries.map((e) => e.rel) : ['<truncated>']
  return { hash: incompleteReasons.length === 0 ? h.digest('hex') : null, files, incompleteReasons }
}

export function computeWorkspaceTrustManifest(cwd: string): WorkspaceTrustManifest {
  const hashes: Partial<Record<TrustConfigKind, string>> = {}
  const summaryItems: TrustConfigItem[] = []
  const incompleteReasons: string[] = []
  const untrustableKinds: TrustConfigKind[] = []
  let workspaceReal = cwd
  try {
    workspaceReal = fs.realpathSync(cwd)
  } catch {
    workspaceReal = cwd
  }
  const piDir = path.join(workspaceReal, '.pi')

  const record = (kind: TrustConfigKind, hash: string | null, reasons: readonly string[]): void => {
    if (reasons.length > 0) {
      incompleteReasons.push(...reasons)
      untrustableKinds.push(kind)
    } else if (hash) hashes[kind] = hash
  }
  for (const [kind, file, label] of [
    ['mcp', 'mcp.json', '.pi/mcp.json (project MCP servers)'],
    ['settings', 'settings.json', '.pi/settings.json (project Pi settings)'],
  ] as const) {
    const res = hashSingleFile(path.join(piDir, file), workspaceReal, `.pi/${file}`)
    if (!res.present) continue
    summaryItems.push({ kind, label })
    record(kind, res.hash, res.incompleteReason ? [res.incompleteReason] : [])
  }
  for (const [kind, sub, filter] of [
    ['agents', 'agents', (rel: string) => rel.endsWith('.md')],
    ['extensions', 'extensions', undefined],
  ] as const) {
    const res = hashDirectory(path.join(piDir, sub), workspaceReal, `.pi/${sub}`, filter)
    if (!res) continue
    for (const rel of res.files) summaryItems.push({ kind, label: `.pi/${sub}/${rel}` })
    record(kind, res.hash, res.incompleteReasons)
  }
  return { version: 1, hashes, summaryItems, incompleteReasons, untrustableKinds }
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

export function verifyWorkspaceTrustManifest(
  storedJson: string | null,
  cwd: string
): TrustManifestVerification {
  const current = computeWorkspaceTrustManifest(cwd)
  const stored = parseStoredHashes(storedJson)
  const changedKinds: TrustConfigKind[] = [...current.untrustableKinds]
  for (const kind of TRUST_KINDS) {
    const next = current.hashes[kind]
    if (next !== undefined && next !== stored?.[kind] && !changedKinds.includes(kind)) {
      changedKinds.push(kind)
    }
  }
  return {
    valid: changedKinds.length === 0 && current.incompleteReasons.length === 0,
    changedKinds,
    summaryItems: current.summaryItems,
    incompleteReasons: current.incompleteReasons,
  }
}
