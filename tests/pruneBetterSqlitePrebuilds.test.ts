import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import pruneHook from '../scripts/pruneBetterSqlitePrebuilds.cjs'

const ALL_PREBUILDS = [
  'darwin-arm64.node',
  'darwin-x64.node',
  'linux-arm64.node',
  'linux-x64.node',
  'linuxmusl-arm64.node',
  'linuxmusl-x64.node',
  'win32-arm64.node',
  'win32-x64.node',
]

const dirs: string[] = []

function makePrebuildsDir(files = ALL_PREBUILDS): string {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-prune-sqlite-'))
  dirs.push(root)
  const prebuilds = path.join(root, 'prebuilds')
  mkdirSync(prebuilds, { recursive: true })
  for (const file of files) writeFileSync(path.join(prebuilds, file), 'stub')
  return prebuilds
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('pruneBetterSqlitePrebuilds', () => {
  it('keeps only darwin-arm64.node on macOS arm64 (arch code 3)', () => {
    const dir = makePrebuildsDir()
    const result = pruneHook.prunePrebuildsDir(dir, 'darwin', 3)
    expect(result.kept).toEqual(['darwin-arm64.node'])
    expect(result.removed).toHaveLength(7)
    expect(readdirSync(dir)).toEqual(['darwin-arm64.node'])
  })

  it('keeps only win32-x64.node on Windows x64 (arch code 1)', () => {
    const dir = makePrebuildsDir()
    const result = pruneHook.prunePrebuildsDir(dir, 'win32', 1)
    expect(result.kept).toEqual(['win32-x64.node'])
    expect(readdirSync(dir)).toEqual(['win32-x64.node'])
  })

  it('keeps both glibc and musl prebuilds on Linux x64', () => {
    const dir = makePrebuildsDir()
    const result = pruneHook.prunePrebuildsDir(dir, 'linux', 1)
    expect(result.kept.sort()).toEqual(['linux-x64.node', 'linuxmusl-x64.node'])
    expect(readdirSync(dir).sort()).toEqual(['linux-x64.node', 'linuxmusl-x64.node'])
  })

  it('throws if any required prebuild is missing (including either Linux libc variant)', () => {
    const macDir = makePrebuildsDir(['linux-x64.node'])
    expect(() => pruneHook.prunePrebuildsDir(macDir, 'darwin', 3)).toThrow(
      /Missing required better-sqlite3 prebuild.*darwin-arm64\.node/
    )

    const linuxMissingGlibc = makePrebuildsDir(['linuxmusl-x64.node'])
    expect(() => pruneHook.prunePrebuildsDir(linuxMissingGlibc, 'linux', 1)).toThrow(
      /Missing required better-sqlite3 prebuild.*linux-x64\.node/
    )

    const linuxMissingMusl = makePrebuildsDir(['linux-x64.node'])
    expect(() => pruneHook.prunePrebuildsDir(linuxMissingMusl, 'linux', 1)).toThrow(
      /Missing required better-sqlite3 prebuild.*linuxmusl-x64\.node/
    )
  })
})
