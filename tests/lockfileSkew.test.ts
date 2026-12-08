import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * CI installs with `npm ci`, so `package-lock.json` is the single authoritative lockfile.
 * Competing lockfiles (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`) cause silent dependency skew
 * between local verification and CI.
 */
const root = resolve(import.meta.dirname, '..')

describe('single authoritative lockfile', () => {
  it('commits package-lock.json and no competing lockfiles', () => {
    expect(existsSync(resolve(root, 'package-lock.json'))).toBe(true)
    expect(existsSync(resolve(root, 'pnpm-lock.yaml'))).toBe(false)
    expect(existsSync(resolve(root, 'pnpm-workspace.yaml'))).toBe(false)
    expect(existsSync(resolve(root, 'yarn.lock'))).toBe(false)
    expect(existsSync(resolve(root, 'bun.lock'))).toBe(false)
  })
})
