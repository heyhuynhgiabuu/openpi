import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createDurableExecutionEnv } from '../electron/pi/durable/executionEnv'

const dirs: string[] = []

function makeWorkspace(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-pienv-'))
  dirs.push(root)
  mkdirSync(path.join(root, 'src'), { recursive: true })
  writeFileSync(path.join(root, 'src', 'index.ts'), 'export const ok = true\n')
  writeFileSync(path.join(root, 'README.md'), '# demo\n')
  return root
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('createDurableExecutionEnv', () => {
  it('uses LocalExecutionEnv with the real pi-env daemon for listFiles and closes cleanly', async () => {
    const workspace = makeWorkspace()
    const warnings: string[] = []
    const handle = createDurableExecutionEnv({
      cwd: workspace,
      useLocalDaemon: true,
      onWarning: (msg) => warnings.push(msg),
    })
    try {
      expect(handle.isRemote).toBe(false)
      const env = handle.envForCwd(workspace)
      expect(env.listFiles).toBeDefined()
      const listed = await env.listFiles?.('.', undefined, BACKGROUND_CONTEXT)
      expect(listed?.ok).toBe(true)
      if (listed?.ok) {
        const paths = listed.value.entries.map((entry) => entry.path)
        expect(paths).toContain('README.md')
        expect(paths).toContain('src/index.ts')
      }
      expect(warnings).toEqual([])
    } finally {
      await handle.close()
    }
  })

  it('falls back cleanly to NodeExecutionEnv with a warning when daemon binary is missing', async () => {
    const workspace = makeWorkspace()
    const warnings: string[] = []
    const handle = createDurableExecutionEnv({
      cwd: workspace,
      useLocalDaemon: true,
      daemonPath: path.join(workspace, 'does-not-exist-pi-env'),
      onWarning: (msg) => warnings.push(msg),
    })
    try {
      const env = handle.envForCwd(workspace)
      const content = await env.readTextFile('README.md', BACKGROUND_CONTEXT)
      expect(content.ok).toBe(true)
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('falling back to NodeExecutionEnv')
    } finally {
      await handle.close()
    }
  })

  it('creates a lazy RemoteExecutionEnv for SSH targets without connecting on construction', async () => {
    const workspace = makeWorkspace()
    const handle = createDurableExecutionEnv({
      cwd: '/remote/repo',
      remote: {
        host: '127.0.0.1',
        knownHostsFile: path.join(workspace, 'known_hosts'),
        hostKeyAlias: 'pi-env-test-box',
      },
    })
    try {
      expect(handle.isRemote).toBe(true)
      const env = handle.envForCwd('/remote/repo')
      expect(env).toBeDefined()
    } finally {
      await handle.close()
    }
  })
})
