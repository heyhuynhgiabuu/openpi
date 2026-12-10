import { describe, expect, it } from 'vitest'
import { listRemoteWorkspaceDir, readRemoteWorkspaceFile } from '../electron/ipc/remoteFiles'
import type { ExecutionEnv } from '../electron/pi/durable/remoteEnvManager'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

function makeHost(overrides: Partial<ExecutionEnv>): DurableMainHost {
  const env = {
    canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
    fileInfo: async (p: string) => ({
      ok: true as const,
      value: { name: 'f', path: p, kind: 'file' as const, size: 12, mtimeMs: 1 },
    }),
    readTextFile: async () => ({ ok: true as const, value: 'hello remote' }),
    listDir: async () => ({ ok: true as const, value: [] }),
    ...overrides,
  } as unknown as ExecutionEnv
  return {
    getRemoteExecutionEnv: async () => env,
  } as unknown as DurableMainHost
}

describe('remoteFiles read & list containment', () => {
  const key = formatRemoteWorkspaceKey('devbox', '/srv/app')

  it('reads files inside remoteCwd and blocks traversal and symlink escapes', async () => {
    const host = makeHost({
      canonicalPath: async (p: string) => {
        if (p === '/srv/app/escape.txt') return { ok: true, value: '/etc/passwd' }
        return { ok: true, value: p }
      },
    })
    expect(await readRemoteWorkspaceFile(host, key, 'src/index.ts')).toEqual({
      content: 'hello remote',
      size: 12,
      truncated: false,
    })
    expect(await readRemoteWorkspaceFile(host, key, '../../etc/passwd')).toBeNull()
    expect(await readRemoteWorkspaceFile(host, key, 'escape.txt')).toBeNull()
  })

  it('checks fileInfo before reading huge files or non-regular files', async () => {
    let readCalled = false
    const hugeHost = makeHost({
      fileInfo: async (p: string) => ({
        ok: true,
        value: { name: 'big.log', path: p, kind: 'file', size: 900_000, mtimeMs: 1 },
      }),
      readTextFile: async () => {
        readCalled = true
        return { ok: true, value: 'never' }
      },
    })
    const res = await readRemoteWorkspaceFile(hugeHost, key, 'big.log')
    expect(res?.truncated).toBe(true)
    expect(readCalled).toBe(false)

    const dirHost = makeHost({
      fileInfo: async (p: string) => ({
        ok: true,
        value: { name: 'sub', path: p, kind: 'directory', size: 0, mtimeMs: 1 },
      }),
    })
    expect(await readRemoteWorkspaceFile(dirHost, key, 'sub')).toBeNull()
  })

  it('lists only directories and regular .md files (excluding symlinks) and supports root /', async () => {
    const host = makeHost({
      listDir: async () => ({
        ok: true,
        value: [
          { name: 'docs', path: '/docs', kind: 'directory', size: 0, mtimeMs: 1 },
          { name: 'README.md', path: '/README.md', kind: 'file', size: 10, mtimeMs: 1 },
          { name: 'link.md', path: '/link.md', kind: 'symlink', size: 10, mtimeMs: 1 },
          { name: 'secret.txt', path: '/secret.txt', kind: 'file', size: 10, mtimeMs: 1 },
        ],
      }),
    })
    const rootKey = formatRemoteWorkspaceKey('devbox', '/')
    expect(await listRemoteWorkspaceDir(host, rootKey, '.')).toEqual([
      { name: 'docs', path: 'docs', isDirectory: true },
      { name: 'README.md', path: 'README.md', isDirectory: false },
    ])
  })
})
