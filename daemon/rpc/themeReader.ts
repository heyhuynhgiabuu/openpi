import fs from 'node:fs'
import path from 'node:path'
import { isPathInside } from '../hostConfig'

const MAX_THEME_BYTES = 256 * 1024

function resolveSafeThemeDir(base: string, dir: string): string | null {
  try {
    const stat = fs.lstatSync(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    const realBase = fs.realpathSync(base)
    const realDir = fs.realpathSync(dir)
    return isPathInside(realBase, realDir) ? realDir : null
  } catch {
    return null
  }
}

function getAllowedThemeRoots(agentDir: string, cwd?: string | null): string[] {
  const candidates: Array<{ base: string; dir: string }> = [
    { base: agentDir, dir: path.join(agentDir, 'themes') },
  ]
  if (cwd) candidates.push({ base: cwd, dir: path.join(cwd, '.pi', 'themes') })
  const roots: string[] = []
  for (const candidate of candidates) {
    const safe = resolveSafeThemeDir(candidate.base, candidate.dir)
    if (safe) roots.push(safe)
  }
  return roots
}

function readThemeJson(
  filePath: string,
  agentDir: string,
  cwd?: string | null
): Record<string, unknown> | null {
  if (!filePath.toLowerCase().endsWith('.json')) return null
  const roots = getAllowedThemeRoots(agentDir, cwd)
  if (roots.length === 0) return null
  try {
    const realTarget = fs.realpathSync(filePath)
    if (!realTarget.toLowerCase().endsWith('.json')) return null
    if (!roots.some((root) => isPathInside(root, realTarget))) return null
    const stat = fs.statSync(realTarget)
    if (!stat.isFile() || stat.size > MAX_THEME_BYTES) return null
    const parsed: unknown = JSON.parse(fs.readFileSync(realTarget, 'utf-8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function resolveHex(value: unknown, vars: Record<string, unknown>): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  if (value.startsWith('#')) return value
  const resolved = vars[value]
  return typeof resolved === 'string' && resolved.startsWith('#') ? resolved : null
}

export function listThemeFiles(
  agentDir: string,
  cwd?: string | null
): Array<{
  name: string
  path: string
  scope: 'global' | 'project'
}> {
  const entries: Array<{ name: string; path: string; scope: 'global' | 'project' }> = []
  const sources: Array<{ base: string; dir: string; scope: 'global' | 'project' }> = [
    { base: agentDir, dir: path.join(agentDir, 'themes'), scope: 'global' },
  ]
  if (cwd) sources.push({ base: cwd, dir: path.join(cwd, '.pi', 'themes'), scope: 'project' })
  for (const source of sources) {
    const safeDir = resolveSafeThemeDir(source.base, source.dir)
    if (!safeDir) continue
    let names: string[]
    try {
      names = fs.readdirSync(safeDir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.json')) continue
      const fullPath = path.join(safeDir, name)
      try {
        const stat = fs.lstatSync(fullPath)
        if (!stat.isFile() || stat.isSymbolicLink()) continue
      } catch {
        continue
      }
      entries.push({ name: name.slice(0, -5), path: fullPath, scope: source.scope })
    }
  }
  return entries
}

export function readThemeTokensFromRoots(
  filePath: string,
  agentDir: string,
  cwd?: string | null
): { vars: Record<string, string>; colors: Record<string, string> } | null {
  const json = readThemeJson(filePath, agentDir, cwd)
  if (!json) return null
  const rawVars =
    typeof json.vars === 'object' && json.vars !== null && !Array.isArray(json.vars)
      ? (json.vars as Record<string, unknown>)
      : {}
  const rawColors =
    typeof json.colors === 'object' && json.colors !== null && !Array.isArray(json.colors)
      ? (json.colors as Record<string, unknown>)
      : {}

  const vars: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawVars)) {
    const hex = resolveHex(value, rawVars)
    if (hex) vars[key] = hex
  }
  const colors: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawColors)) {
    const hex = resolveHex(value, rawVars)
    if (hex) colors[key] = hex
  }
  return { vars, colors }
}
