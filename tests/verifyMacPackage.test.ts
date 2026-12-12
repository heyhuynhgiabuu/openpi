import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertPackagedResources, PWA_SHELL_FILES } from '../scripts/verifyMacPackage.mjs'

let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

function completeResources(): string {
  dir = mkdtempSync(join(tmpdir(), 'openpi-resources-'))
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n')
  mkdirSync(join(dir, 'pi-env-daemons'))
  for (const name of ['pi-env-linux-x64.gz', 'pi-env-linux-arm64.gz']) {
    writeFileSync(join(dir, 'pi-env-daemons', name), '')
  }
  mkdirSync(join(dir, 'pwa'))
  for (const name of SERVED_SHELL_FILES) writeFileSync(join(dir, 'pwa', name), '')
  return dir
}

// Independent of PWA_SHELL_FILES: dropping a name from the check must fail here, not just
// drop its test case. These are the files electron/remote/shell.ts serves.
const SERVED_SHELL_FILES = ['index.html', 'app.js', 'app.css']

describe('assertPackagedResources', () => {
  it('checks every file the remote shell serves', () => {
    expect([...PWA_SHELL_FILES].sort()).toEqual([...SERVED_SHELL_FILES].sort())
  })

  it('accepts a complete Resources folder', () => {
    expect(() => assertPackagedResources(completeResources())).not.toThrow()
  })

  it.each(SERVED_SHELL_FILES)('fails when the remote shell file pwa/%s is missing', (file) => {
    const resources = completeResources()
    unlinkSync(join(resources, 'pwa', file))

    expect(() => assertPackagedResources(resources)).toThrow(
      `Missing packaged remote shell file: ${join(resources, 'pwa', file)}`
    )
  })

  it('still fails when the changelog is missing', () => {
    const resources = completeResources()
    unlinkSync(join(resources, 'CHANGELOG.md'))

    expect(() => assertPackagedResources(resources)).toThrow(/Missing packaged changelog/)
  })
})
