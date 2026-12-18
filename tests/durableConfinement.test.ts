import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

/**
 * Confinement & permanent zero-legacy gate:
 * 1. `@earendil-works/pi-durable` may only be imported inside `electron/pi/durable/`.
 * 2. `electron/pi/durable/` may never import `electron`.
 * 3. `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-agent-core`,
 *    `better-sqlite3`, and `@types/better-sqlite3` are permanently banned from `package.json`,
 *    `package-lock.json` (including transitive deps), and all source/test/script/config files.
 */

const ROOT = join(import.meta.dirname, '..')
const ALLOWED_DIR = 'electron/pi/durable'
const IMPORT_DURABLE_RE =
  /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])@earendil-works\/(?:pi-durable|pi-env)/
const BANNED_PACKAGES = [
  '@earendil-works/pi-coding-agent',
  '@earendil-works/pi-tui',
  '@earendil-works/pi-agent-core',
  'better-sqlite3',
  '@types/better-sqlite3',
  '@ff-labs/fff-node',
  'ffi-rs',
] as const
const BANNED_SPEC_PATTERN =
  '(?:@earendil-works\\/pi-(?:coding-agent|tui|agent-core)|@types\\/better-sqlite3|better-sqlite3|@ff-labs\\/fff-node|ffi-rs)'
const BANNED_IMPORT_RE = new RegExp(
  `(?:from\\s+['"]|import\\s+['"]|import\\s*\\(\\s*['"]|require(?:\\.resolve)?\\s*\\(\\s*['"]|import\\.meta\\.resolve\\s*\\(\\s*['"]|vi\\.mock\\s*\\(\\s*['"]|reference\\s+types=['"])${BANNED_SPEC_PATTERN}`
)
const SELF_TEST_PATH = 'tests/durableConfinement.test.ts'

const packageJsonSchema = z.object({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
  peerDependencies: z.record(z.string(), z.unknown()).optional(),
  overrides: z.record(z.string(), z.unknown()).optional(),
})

const packageLockSchema = z.object({
  packages: z.record(z.string(), z.unknown()).optional(),
})

function repoPath(file: string): string {
  return relative(ROOT, file).split(sep).join('/')
}

async function walkFiles(
  dir: string,
  includeTestsAndDeclarations: boolean,
  out: string[] = []
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue
      await walkFiles(full, includeTestsAndDeclarations, out)
    } else if (/\.(ts|tsx|mts|cts|mjs|cjs|js)$/.test(entry.name)) {
      if (!includeTestsAndDeclarations && /\.(test|d)\.(ts|tsx|cts|mts)$/.test(entry.name)) continue
      out.push(full)
    }
  }
  return out
}

describe('pi-durable import confinement & zero-legacy gate', () => {
  it('keeps pi-durable imports inside electron/pi/durable/', async () => {
    const violations: string[] = []
    for (const dir of ['electron', 'src', 'pwa', 'scripts', 'tests']) {
      const files = await walkFiles(join(ROOT, dir), false)
      for (const file of files) {
        const path = repoPath(file)
        if (path.startsWith(`${ALLOWED_DIR}/`)) continue
        const source = await readFile(file, 'utf8')
        if (IMPORT_DURABLE_RE.test(source)) violations.push(path)
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps electron imports out of electron/pi/durable/', async () => {
    const violations: string[] = []
    const durableFiles = await walkFiles(join(ROOT, ALLOWED_DIR), false)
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

  it('keeps legacy packages out of package.json and package-lock.json (direct and transitive)', async () => {
    const pkg = packageJsonSchema.parse(
      JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
    )
    for (const name of BANNED_PACKAGES) {
      expect(pkg.dependencies?.[name]).toBeUndefined()
      expect(pkg.devDependencies?.[name]).toBeUndefined()
      expect(pkg.optionalDependencies?.[name]).toBeUndefined()
      expect(pkg.peerDependencies?.[name]).toBeUndefined()
      expect(pkg.overrides?.[name]).toBeUndefined()
    }

    const lock = packageLockSchema.parse(
      JSON.parse(await readFile(join(ROOT, 'package-lock.json'), 'utf8'))
    )
    const lockKeys = Object.keys(lock.packages ?? {})
    const transitiveViolations = lockKeys.filter((key) =>
      BANNED_PACKAGES.some(
        (pkgName) => key === `node_modules/${pkgName}` || key.endsWith(`/node_modules/${pkgName}`)
      )
    )
    expect(transitiveViolations).toEqual([])
  })

  it('keeps legacy package imports out of all source, test, declaration, script, and config files', async () => {
    const violations: string[] = []
    for (const dir of ['electron', 'src', 'pwa', 'scripts', 'tests']) {
      const files = await walkFiles(join(ROOT, dir), true)
      for (const file of files) {
        const rel = repoPath(file)
        if (rel === SELF_TEST_PATH) continue
        const source = await readFile(file, 'utf8')
        if (BANNED_IMPORT_RE.test(source)) violations.push(rel)
      }
    }
    for (const configFile of [
      'electron.vite.config.ts',
      'electron-builder.json',
      'oxlint.config.ts',
      'vite.pwa.config.ts',
      'vitest.config.ts',
      'playwright.config.ts',
      'tsconfig.json',
      'tsconfig.node.json',
    ]) {
      const full = join(ROOT, configFile)
      if (!existsSync(full)) continue
      const source = await readFile(full, 'utf8')
      if (BANNED_PACKAGES.some((pkg) => source.includes(pkg))) violations.push(configFile)
    }
    expect(violations).toEqual([])
  })
})
