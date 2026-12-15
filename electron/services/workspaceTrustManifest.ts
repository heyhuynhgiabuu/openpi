import { createHash } from 'node:crypto'
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  type Dirent,
} from 'node:fs'
import path from 'node:path'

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

function hashSingleFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return null
    return createHash('sha256').update(readFileSync(filePath)).digest('hex')
  } catch {
    return null
  }
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return target
  }
}

function collectFilesSorted(dir: string, filter?: (rel: string) => boolean): string[] {
  const out: string[] = []
  const visitedDirs = new Set<string>([safeRealpath(dir)])
  const walk = (current: string, prefix: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    const sorted = [...entries].sort((a, b) => String(a.name).localeCompare(String(b.name)))
    for (const entry of sorted) {
      const name = String(entry.name)
      const rel = prefix ? `${prefix}/${name}` : name
      const full = path.join(current, name)
      if (entry.isSymbolicLink()) {
        try {
          const st = statSync(full)
          if (st.isDirectory()) {
            const real = safeRealpath(full)
            if (!visitedDirs.has(real)) {
              visitedDirs.add(real)
              walk(full, rel)
            }
          } else if (st.isFile() && (!filter || filter(rel))) {
            out.push(rel)
          }
        } catch {
          if (!filter || filter(rel)) out.push(rel)
        }
      } else if (entry.isDirectory()) {
        const real = safeRealpath(full)
        if (!visitedDirs.has(real)) {
          visitedDirs.add(real)
          walk(full, rel)
        }
      } else if (entry.isFile() && (!filter || filter(rel))) {
        out.push(rel)
      }
    }
  }
  walk(dir, '')
  return out
}

function hashDirectory(
  dir: string,
  filter?: (rel: string) => boolean
): { hash: string; files: string[] } | null {
  if (!existsSync(dir)) return null
  const files = collectFilesSorted(dir, filter)
  if (files.length === 0) return null
  const h = createHash('sha256')
  for (const rel of files) {
    const full = path.join(dir, rel)
    try {
      const data = readFileSync(full)
      h.update(rel).update('\0').update(data).update('\0')
    } catch {
      try {
        const target = readlinkSync(full)
        h.update(rel).update('\0<symlink:').update(target).update('>\0')
      } catch {
        h.update(rel).update('\0<unreadable>\0')
      }
    }
  }
  return { hash: h.digest('hex'), files }
}

/**
 * Compute a deterministic SHA-256 manifest of executable project config inside `<cwd>/.pi/`:
 * `.pi/mcp.json`, `.pi/settings.json`, `.pi/agents/*.md`, and `.pi/extensions/**`.
 */
export function computeWorkspaceTrustManifest(cwd: string): WorkspaceTrustManifest {
  const hashes: Partial<Record<TrustConfigKind, string>> = {}
  const summaryItems: TrustConfigItem[] = []
  const piDir = path.join(cwd, '.pi')

  const mcpHash = hashSingleFile(path.join(piDir, 'mcp.json'))
  if (mcpHash) {
    hashes.mcp = mcpHash
    summaryItems.push({ kind: 'mcp', label: '.pi/mcp.json (project MCP servers)' })
  }

  const settingsHash = hashSingleFile(path.join(piDir, 'settings.json'))
  if (settingsHash) {
    hashes.settings = settingsHash
    summaryItems.push({ kind: 'settings', label: '.pi/settings.json (project Pi settings)' })
  }

  const agents = hashDirectory(path.join(piDir, 'agents'), (rel) => rel.endsWith('.md'))
  if (agents) {
    hashes.agents = agents.hash
    for (const rel of agents.files) {
      summaryItems.push({ kind: 'agents', label: `.pi/agents/${rel}` })
    }
  }

  const extensions = hashDirectory(path.join(piDir, 'extensions'))
  if (extensions) {
    hashes.extensions = extensions.hash
    for (const rel of extensions.files) {
      summaryItems.push({ kind: 'extensions', label: `.pi/extensions/${rel}` })
    }
  }

  return { version: 1, hashes, summaryItems }
}

export function serializeTrustManifest(manifest: WorkspaceTrustManifest): string {
  return JSON.stringify({ version: manifest.version, hashes: manifest.hashes })
}

function parseStoredHashes(raw: string | null): Partial<Record<TrustConfigKind, string>> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const hashes = (parsed as { hashes?: unknown }).hashes
    if (!hashes || typeof hashes !== 'object') return null
    const out: Partial<Record<TrustConfigKind, string>> = {}
    for (const kind of TRUST_KINDS) {
      const val = (hashes as Record<string, unknown>)[kind]
      if (typeof val === 'string' && val.length > 0) out[kind] = val
    }
    return out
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
  if (stored === null) {
    for (const kind of TRUST_KINDS) {
      if (current.hashes[kind] !== undefined) changedKinds.push(kind)
    }
    return {
      valid: changedKinds.length === 0,
      changedKinds,
      summaryItems: current.summaryItems,
    }
  }
  for (const kind of TRUST_KINDS) {
    const prev = stored[kind]
    const next = current.hashes[kind]
    // Removing a previously trusted config file does not expand trust; adding or editing does.
    if (next !== undefined && next !== prev) changedKinds.push(kind)
  }
  return {
    valid: changedKinds.length === 0,
    changedKinds,
    summaryItems: current.summaryItems,
  }
}
