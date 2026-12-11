import fs from 'node:fs'
import path from 'node:path'
import type { IpcMain } from 'electron'
import { z } from 'zod'
import { IPC } from '../../src/lib/ipc'
import { isPathInside } from '../services/shellEnv'

const MAX_THEME_BYTES = 256 * 1024
const themePathSchema = z.string().min(1)

export interface ThemeIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getCwd: () => string | null
}

function getAllowedThemeRoots(deps: ThemeIpcDeps): string[] {
  const candidates = [path.join(deps.getAgentDir(), 'themes')]
  const cwd = deps.getCwd()
  if (cwd) candidates.push(path.join(cwd, '.pi', 'themes'))
  const roots: string[] = []
  for (const dir of candidates) {
    try {
      roots.push(fs.realpathSync(dir))
    } catch {
      // missing theme directory is expected
    }
  }
  return roots
}

function readThemeJson(rawPath: unknown, deps: ThemeIpcDeps): Record<string, unknown> | null {
  const parsed = themePathSchema.safeParse(rawPath)
  if (!parsed.success || !parsed.data.toLowerCase().endsWith('.json')) return null
  const roots = getAllowedThemeRoots(deps)
  if (roots.length === 0) return null
  try {
    const realTarget = fs.realpathSync(parsed.data)
    if (!realTarget.toLowerCase().endsWith('.json')) return null
    if (!roots.some((root) => isPathInside(root, realTarget))) return null
    const stat = fs.statSync(realTarget)
    if (!stat.isFile() || stat.size > MAX_THEME_BYTES) return null
    return JSON.parse(fs.readFileSync(realTarget, 'utf-8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function resolveHex(
  value: string | number | undefined,
  vars: Record<string, string | number>
): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') return null
  if (value.startsWith('#')) return value
  const resolved = vars[value]
  if (typeof resolved === 'string' && resolved.startsWith('#')) return resolved
  return null
}

export function registerThemeIpc(deps: ThemeIpcDeps): void {
  deps.ipcMain.handle(IPC.READ_THEME_COLORS, (_event, rawPath: unknown) => {
    const json = readThemeJson(rawPath, deps)
    if (!json) return null
    const vars = (json.vars ?? {}) as Record<string, string | number>
    const colors = (json.colors ?? {}) as Record<string, string | number>

    return {
      accent: resolveHex(colors.accent, vars),
      border: resolveHex(colors.border, vars),
      userMessageBg: resolveHex(colors.userMessageBg, vars),
      toolSuccessBg: resolveHex(colors.toolSuccessBg, vars),
      toolErrorBg: resolveHex(colors.toolErrorBg, vars),
      syntaxKeyword: resolveHex(colors.syntaxKeyword, vars),
      syntaxString: resolveHex(colors.syntaxString, vars),
      mdHeading: resolveHex(colors.mdHeading, vars),
    }
  })

  deps.ipcMain.handle(IPC.READ_THEME_TOKENS, (_event, rawPath: unknown) => {
    const json = readThemeJson(rawPath, deps)
    if (!json) return null
    const rawVars = (json.vars ?? {}) as Record<string, string | number>
    const rawColors = (json.colors ?? {}) as Record<string, string | number>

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
  })
}
