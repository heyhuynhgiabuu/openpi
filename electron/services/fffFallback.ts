/**
 * fffFallback.ts — Pure Node filesystem fallback for workspace file search
 * when `pi-env` `openFileSearch` is unavailable.
 */

import fs from 'node:fs'
import path from 'node:path'
import type { FffFileResult } from '../../src/lib/ipc'

export const WORKSPACE_SEARCH_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'dist',
  'dist-electron',
  'release',
  'coverage',
  'playwright-report',
  'test-results',
])

export function fallbackFileSearch(
  cwd: string | null,
  query: string,
  pageSize: number
): FffFileResult[] {
  if (!cwd) return []
  const normalizedQuery = query.trim().toLowerCase()
  const hits: Array<FffFileResult & { score: number }> = []
  const stack = ['']
  let visited = 0
  const maxVisited = 8000

  while (stack.length > 0 && visited < maxVisited) {
    const relDir = stack.pop() ?? ''
    const absDir = path.join(cwd, relDir)
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      visited++
      if (WORKSPACE_SEARCH_SKIP_DIRS.has(entry.name)) continue
      if (entry.name.startsWith('.')) continue

      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name

      if (entry.isDirectory()) {
        stack.push(childRel)
      } else if (entry.isFile()) {
        const score = fallbackScore(childRel, entry.name, normalizedQuery)
        if (score !== null) {
          hits.push({
            relativePath: childRel,
            fileName: entry.name,
            dir: relDir,
            score,
          })
        }
      }
    }
  }

  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, pageSize).map(({ score: _s, ...rest }) => rest)
}

function fallbackScore(relativePath: string, fileName: string, query: string): number | null {
  const lowerPath = relativePath.toLowerCase()
  if (!lowerPath.includes(query)) return null

  let score = 0
  if (fileName.toLowerCase() === query) score += 100
  else if (fileName.toLowerCase().startsWith(query)) score += 50
  else if (fileName.toLowerCase().includes(query)) score += 20
  score += Math.max(0, 50 - relativePath.length)
  score -= (relativePath.split('/').length - 1) * 5
  return score
}
