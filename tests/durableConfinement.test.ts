import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  extractModuleSpecifiers,
  isElectronSpecifier,
  resolveRelativeModule,
} from './helpers/confinementAst'

/**
 * Confinement & permanent zero-legacy gate:
 * 1. `@earendil-works/pi-durable` may only be imported inside `electron/pi/durable/`.
 * 2. Zero `electron` imports (direct, type, or transitive) anywhere in `electron/`, `daemon/`,
 *    `src/`, or `scripts/`.
 * 3. Legacy Pi/SQLite/Electron packages are permanently banned from `package.json`,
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
  'electron',
  'electron-builder',
  'electron-vite',
  'electron-log',
  'electron-updater',
  '@electron/rebuild',
] as const
const BANNED_SPEC_PATTERN =
  '(?:@earendil-works\\/pi-(?:coding-agent|tui|agent-core)|@types\\/better-sqlite3|better-sqlite3|@ff-labs\\/fff-node|ffi-rs|@electron\\/rebuild|electron(?:-builder|-vite|-log|-updater)?(?:\\/|$|[\'"]))'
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
    for (const dir of ['electron', 'daemon', 'src', 'scripts', 'tests']) {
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

  it('keeps electron imports out of electron/, daemon/, src/, and scripts/ (direct and transitive runtime)', async () => {
    const allFiles: string[] = []
    for (const dir of ['electron', 'daemon', 'src', 'scripts']) {
      allFiles.push(...(await walkFiles(join(ROOT, dir), false)))
    }

    const directViolations: string[] = []
    const runtimeSpecsByFile = new Map<string, string[]>()
    for (const file of allFiles) {
      const source = await readFile(file, 'utf8')
      const anySpecs = extractModuleSpecifiers(file, source, 'any')
      if (anySpecs.some(isElectronSpecifier)) directViolations.push(repoPath(file))
      runtimeSpecsByFile.set(file, extractModuleSpecifiers(file, source, 'runtime'))
    }
    expect(directViolations).toEqual([])

    const transitiveViolations: string[] = []
    const visited = new Set<string>()
    const queue = allFiles.map((file) => ({ file, trail: [repoPath(file)] }))
    while (queue.length > 0) {
      const current = queue.shift()
      if (!current || visited.has(current.file)) continue
      visited.add(current.file)
      let specs = runtimeSpecsByFile.get(current.file)
      if (!specs) {
        const source = await readFile(current.file, 'utf8')
        specs = extractModuleSpecifiers(current.file, source, 'runtime')
        runtimeSpecsByFile.set(current.file, specs)
      }
      for (const spec of specs) {
        if (isElectronSpecifier(spec)) {
          transitiveViolations.push(`${current.trail.join(' -> ')} -> ${spec}`)
          continue
        }
        const resolved = resolveRelativeModule(current.file, spec)
        if (resolved && !visited.has(resolved)) {
          queue.push({ file: resolved, trail: [...current.trail, repoPath(resolved)] })
        }
      }
    }
    expect(transitiveViolations).toEqual([])
  }, 30_000)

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
    for (const dir of ['electron', 'daemon', 'src', 'scripts', 'tests']) {
      const files = await walkFiles(join(ROOT, dir), true)
      for (const file of files) {
        const rel = repoPath(file)
        if (rel === SELF_TEST_PATH) continue
        const source = await readFile(file, 'utf8')
        if (BANNED_IMPORT_RE.test(source)) violations.push(rel)
      }
    }
    for (const configFile of [
      'vite.config.ts',
      'oxlint.config.ts',
      'vitest.config.ts',
      'playwright.config.ts',
      'tsconfig.json',
      'tsconfig.node.json',
    ]) {
      const full = join(ROOT, configFile)
      if (!existsSync(full)) continue
      const source = await readFile(full, 'utf8')
      const packages =
        configFile === 'tsconfig.json'
          ? BANNED_PACKAGES.filter((pkg) => pkg !== 'electron')
          : BANNED_PACKAGES
      if (packages.some((pkg) => source.includes(pkg))) violations.push(configFile)
    }
    expect(violations).toEqual([])
  })

  it('catches import type nodes, triple-slash electron references, and edge-case re-exports', () => {
    const anySpecs = extractModuleSpecifiers(
      'sample.ts',
      [
        '/// <reference types="electron" />',
        "type A = import('electron').App",
        'export type Foo = string',
        "export { bar } from './usesElectron'",
      ].join('\n'),
      'any'
    )
    expect(anySpecs).toEqual(['electron', 'electron', './usesElectron'])
    const runtimeSpecs = extractModuleSpecifiers(
      'sample.ts',
      [
        'export type Foo = string',
        "export { bar } from './usesElectron'",
        "import type, { rt } from './other'",
        'const u = "https://x.com"; import{a}from"./compact"',
      ].join('\n'),
      'runtime'
    )
    expect(runtimeSpecs).toEqual(['./usesElectron', './other', './compact'])
  })
})
