import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatWithWorkspaceOxfmt,
  resolveWorkspaceOxfmt,
} from '../electron/services/workspaceFormatter'

let tmp: string | null = null
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  tmp = null
})

/** A workspace whose node_modules holds a stand-in oxfmt that upper-cases stdin. */
function workspaceWithFakeOxfmt(): string {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'openpi-fmt-')))
  const pkg = join(tmp, 'node_modules', 'oxfmt')
  mkdirSync(join(pkg, 'bin'), { recursive: true })
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'oxfmt', bin: { oxfmt: 'bin/oxfmt' } })
  )
  writeFileSync(
    join(pkg, 'bin', 'oxfmt'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(process.argv.slice(2).join(' ')+'|'+s.toUpperCase()))\n"
  )
  return tmp
}

describe('workspace oxfmt', () => {
  it("runs the workspace's own oxfmt through Node, without a shell or npx", () => {
    const cwd = workspaceWithFakeOxfmt()
    const file = join(cwd, 'a.ts')

    expect(formatWithWorkspaceOxfmt(cwd, file, 'const a = 1\n')).toBe(
      `--stdin-filepath ${file}|CONST A = 1\n`
    )
  })

  it('finds oxfmt installed in an ancestor, as Node resolution does', () => {
    const root = workspaceWithFakeOxfmt()
    const sub = join(root, 'packages', 'app')
    mkdirSync(sub, { recursive: true })

    expect(resolveWorkspaceOxfmt(sub)).toBe(join(root, 'node_modules', 'oxfmt', 'bin', 'oxfmt'))
  })

  it('refuses, instead of downloading oxfmt, in a workspace that has none', () => {
    tmp = mkdtempSync(join(tmpdir(), 'openpi-fmt-none-'))

    expect(resolveWorkspaceOxfmt(tmp)).toBeNull()
    expect(() => formatWithWorkspaceOxfmt(tmp ?? '', join(tmp ?? '', 'a.ts'), 'x')).toThrow(
      /oxfmt is not installed in this workspace/
    )
  })

  it('formats with the real oxfmt this repository depends on', () => {
    const repo = join(__dirname, '..')
    const formatted = formatWithWorkspaceOxfmt(repo, join(repo, 'x.ts'), 'const a = {b:1}\n')
    expect(formatted).toBe('const a = { b: 1 }\n')
  }, 30_000)
})
