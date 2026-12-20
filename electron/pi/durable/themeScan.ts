import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { isPathInside } from '../../../daemon/hostConfig'
import {
  type ResourceScanRoots,
  readSortedDir,
  recordOverride,
  type ScannedScope,
  scopedSubdirs,
} from './scanShared'

const themeFileSchema = z.object({ name: z.string().optional() }).passthrough()

export interface ScannedTheme {
  name: string
  filePath: string
  scope: ScannedScope
  source: string
}

export function scanThemes(
  roots: ResourceScanRoots,
  diagnostics: CustomizationDiagnostic[]
): ScannedTheme[] {
  const byName = new Map<string, ScannedTheme>()
  for (const root of scopedSubdirs(roots, 'themes')) {
    const rootReal = realPathOrNull(root.dir)
    if (!rootReal) continue
    for (const entry of readSortedDir(root.dir)) {
      if (!entry.endsWith('.json') || entry.startsWith('.')) continue
      const filePath = path.resolve(root.dir, entry)
      try {
        // Same rule as the theme IPC (electron/ipc/themes.ts): a theme whose real file is
        // outside its folder could never be previewed or applied, so say why, unread.
        const real = realpathSync(filePath)
        const skipReason = !isPathInside(rootReal, real)
          ? `it links to ${real}, outside ${root.dir}. Copy the theme file into that folder to use it.`
          : !real.toLowerCase().endsWith('.json')
            ? `it links to ${real}, which is not a .json file. Point the link at a .json theme file.`
            : null
        if (skipReason) {
          diagnostics.push({
            type: 'warning',
            message: `Skipped theme ${filePath}: ${skipReason}`,
            path: filePath,
          })
          continue
        }
        const parsed = themeFileSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf-8')))
        if (!parsed.success) {
          diagnostics.push({
            type: 'warning',
            message: `Invalid theme format in ${filePath}`,
            path: filePath,
          })
          continue
        }
        const fallback = path.basename(entry, '.json')
        const rawName = parsed.data.name?.trim()
        const name = rawName && rawName.length > 0 ? rawName : fallback
        const key = name.toLowerCase()
        const previous = byName.get(key)
        if (previous) recordOverride(diagnostics, 'Theme', name, filePath, previous.filePath)
        byName.set(key, { name, filePath, scope: root.scope, source: root.source })
      } catch (error) {
        diagnostics.push({
          type: 'warning',
          message: `Failed to parse theme ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
          path: filePath,
        })
      }
    }
  }
  return [...byName.values()]
}

function realPathOrNull(dir: string): string | null {
  try {
    return realpathSync(dir)
  } catch {
    return null
  }
}
