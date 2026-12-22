import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { isPathInside } from '../hostConfig'

const MAX_THEME_BYTES = 256 * 1024

const sectionRecordSchema = z.record(z.string(), z.unknown())
const themeJsonSchema = z
  .object({ vars: z.unknown().optional(), colors: z.unknown().optional() })
  .passthrough()

type ThemeJson = z.infer<typeof themeJsonSchema>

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

function readThemeJson(filePath: string, agentDir: string, cwd?: string | null): ThemeJson | null {
  if (!filePath.toLowerCase().endsWith('.json')) return null
  const roots = getAllowedThemeRoots(agentDir, cwd)
  if (roots.length === 0) return null
  try {
    const realTarget = fs.realpathSync(filePath)
    if (!realTarget.toLowerCase().endsWith('.json')) return null
    if (!roots.some((root) => isPathInside(root, realTarget))) return null
    const stat = fs.statSync(realTarget)
    if (!stat.isFile() || stat.size > MAX_THEME_BYTES) return null
    const parsed = themeJsonSchema.safeParse(JSON.parse(fs.readFileSync(realTarget, 'utf-8')))
    return parsed.success ? parsed.data : null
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

function loadThemeSections(
  filePath: string,
  agentDir: string,
  cwd?: string | null
): { rawVars: Record<string, unknown>; rawColors: Record<string, unknown> } | null {
  const json = readThemeJson(filePath, agentDir, cwd)
  if (!json) return null
  const varsParsed = sectionRecordSchema.safeParse(json.vars)
  const colorsParsed = sectionRecordSchema.safeParse(json.colors)
  return {
    rawVars: varsParsed.success ? varsParsed.data : {},
    rawColors: colorsParsed.success ? colorsParsed.data : {},
  }
}

export interface ThemeColors {
  accent: string | null
  border: string | null
  userMessageBg: string | null
  toolSuccessBg: string | null
  toolErrorBg: string | null
  syntaxKeyword: string | null
  syntaxString: string | null
  mdHeading: string | null
}

export function readThemeColorsFromRoots(
  filePath: string,
  agentDir: string,
  cwd?: string | null
): ThemeColors | null {
  const sections = loadThemeSections(filePath, agentDir, cwd)
  if (!sections) return null
  const { rawVars, rawColors } = sections
  return {
    accent: resolveHex(rawColors.accent, rawVars),
    border: resolveHex(rawColors.border, rawVars),
    userMessageBg: resolveHex(rawColors.userMessageBg, rawVars),
    toolSuccessBg: resolveHex(rawColors.toolSuccessBg, rawVars),
    toolErrorBg: resolveHex(rawColors.toolErrorBg, rawVars),
    syntaxKeyword: resolveHex(rawColors.syntaxKeyword, rawVars),
    syntaxString: resolveHex(rawColors.syntaxString, rawVars),
    mdHeading: resolveHex(rawColors.mdHeading, rawVars),
  }
}

export function readThemeTokensFromRoots(
  filePath: string,
  agentDir: string,
  cwd?: string | null
): { vars: Record<string, string>; colors: Record<string, string> } | null {
  const sections = loadThemeSections(filePath, agentDir, cwd)
  if (!sections) return null
  const { rawVars, rawColors } = sections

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
