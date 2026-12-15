import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeLocalPiEnvFileSearch, searchLocalPiEnvFiles } from '../electron/pi/durable/fileSearch'

const dirs: string[] = []

afterEach(async () => {
  await closeLocalPiEnvFileSearch(true)
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('pi-env@1.10.0 openFileSearch real local daemon integration', () => {
  it('returns real matching files, returns [] on 0 matches without fallback, and closes cleanly', async () => {
    const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-pienv-search-')))
    dirs.push(ws)
    fs.mkdirSync(path.join(ws, 'src', 'utils'), { recursive: true })
    fs.writeFileSync(path.join(ws, 'src', 'index.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(ws, 'src', 'utils', 'alphaNeedle.ts'), 'export const b = 2\n')

    await expect
      .poll(
        async () => {
          const hits = await searchLocalPiEnvFiles(ws, 'alphaNeedle', 20)
          return hits?.some((h) => h.relativePath === 'src/utils/alphaNeedle.ts') ?? false
        },
        { timeout: 5_000 }
      )
      .toBe(true)

    const empty = await searchLocalPiEnvFiles(ws, 'zzznomatchanywhere999', 20)
    expect(empty).toEqual([])
  })
})
