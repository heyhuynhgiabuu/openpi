import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Phase 8 confinement: @earendil-works/pi-durable may only be imported inside electron/pi/durable/. */

const ROOT = join(import.meta.dirname, '..')
const ALLOWED_DIR = 'electron/pi/durable'
const SCAN_DIRS = ['electron', 'src', 'tests']

/** Posix-normalized path relative to the repo root, so the check behaves the same on Windows. */
function repoPath(file: string): string {
  return relative(ROOT, file).split(sep).join('/')
}

async function walkSources(dir: string, out: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue
      await walkSources(full, out)
    } else if (
      /\.(ts|tsx|mts|cts|mjs|cjs|js)$/.test(entry.name) &&
      !/\.(test|d)\.(ts|tsx)$/.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

const IMPORT_DURABLE_RE =
  /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])@earendil-works\/pi-durable/

describe('pi-durable import confinement', () => {
  it('keeps pi-durable imports inside electron/pi/durable/', async () => {
    const violations: string[] = []
    for (const dir of SCAN_DIRS) {
      const files = await walkSources(join(ROOT, dir))
      for (const file of files) {
        const path = repoPath(file)
        if (path.startsWith(`${ALLOWED_DIR}/`)) continue
        const source = await readFile(file, 'utf8')
        if (IMPORT_DURABLE_RE.test(source)) violations.push(path)
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps @earendil-works/pi-coding-agent and @earendil-works/pi-tui out of electron/pi/durable/', async () => {
    const violations: string[] = []
    const durableFiles = await walkSources(join(ROOT, ALLOWED_DIR))
    for (const file of durableFiles) {
      const source = await readFile(file, 'utf8')
      if (
        source.includes('@earendil-works/pi-coding-agent') ||
        source.includes('@earendil-works/pi-tui')
      ) {
        violations.push(repoPath(file))
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps electron imports out of electron/pi/durable/', async () => {
    const violations: string[] = []
    const durableFiles = await walkSources(join(ROOT, ALLOWED_DIR))
    for (const file of durableFiles) {
      const source = await readFile(file, 'utf8')
      if (
        /from\s+['"]electron['"]/.test(source) ||
        /require\s*\(\s*['"]electron['"]\s*\)/.test(source)
      ) {
        violations.push(repoPath(file))
      }
    }
    expect(violations).toEqual([])
  })
})
