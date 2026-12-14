import { FileError } from '@earendil-works/pi-durable/env'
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

  it('lists contained symlinks (md files and dirs) while dropping escaping, broken, and non-md links', async () => {
    const host = makeHost({
      canonicalPath: async (p: string) => {
        if (p === '/srv/app/alias.md') return { ok: true, value: '/srv/app/docs/note.md' }
        if (p === '/srv/app/linked-docs') return { ok: true, value: '/srv/app/docs' }
        if (p === '/srv/app/script.sh') return { ok: true, value: '/srv/app/bin/run.sh' }
        if (p === '/srv/app/escape.md') return { ok: true, value: '/etc/passwd' }
        if (p === '/srv/app/escape-dir') return { ok: true, value: '/etc' }
        if (p === '/srv/app/broken.md') {
          return { ok: false, error: new FileError('not_found', 'missing', p) }
        }
        return { ok: true, value: p }
      },
      fileInfo: async (p: string) => {
        if (p === '/srv/app/docs' || p === '/etc') {
          return {
            ok: true,
            value: { name: 'docs', path: p, kind: 'directory', size: 0, mtimeMs: 1 },
          }
        }
        return {
          ok: true,
          value: { name: 'f', path: p, kind: 'file', size: 10, mtimeMs: 1 },
        }
      },
      listDir: async () => ({
        ok: true,
        value: [
          { name: 'docs', path: '/srv/app/docs', kind: 'directory', size: 0, mtimeMs: 1 },
          { name: 'README.md', path: '/srv/app/README.md', kind: 'file', size: 10, mtimeMs: 1 },
          { name: 'alias.md', path: '/srv/app/alias.md', kind: 'symlink', size: 0, mtimeMs: 1 },
          {
            name: 'linked-docs',
            path: '/srv/app/linked-docs',
            kind: 'symlink',
            size: 0,
            mtimeMs: 1,
          },
          { name: 'script.sh', path: '/srv/app/script.sh', kind: 'symlink', size: 0, mtimeMs: 1 },
          { name: 'escape.md', path: '/srv/app/escape.md', kind: 'symlink', size: 0, mtimeMs: 1 },
          { name: 'escape-dir', path: '/srv/app/escape-dir', kind: 'symlink', size: 0, mtimeMs: 1 },
          { name: 'broken.md', path: '/srv/app/broken.md', kind: 'symlink', size: 0, mtimeMs: 1 },
          { name: 'secret.txt', path: '/srv/app/secret.txt', kind: 'file', size: 10, mtimeMs: 1 },
        ],
      }),
    })
    expect(await listRemoteWorkspaceDir(host, key, '.')).toEqual([
      { name: 'docs', path: 'docs', isDirectory: true },
      { name: 'README.md', path: 'README.md', isDirectory: false },
      { name: 'alias.md', path: 'alias.md', isDirectory: false },
      { name: 'linked-docs', path: 'linked-docs', isDirectory: true },
    ])

    const rootHost = makeHost({
      listDir: async () => ({
        ok: true,
        value: [
          { name: 'docs', path: '/docs', kind: 'directory', size: 0, mtimeMs: 1 },
          { name: 'README.md', path: '/README.md', kind: 'file', size: 10, mtimeMs: 1 },
        ],
      }),
    })
    const rootKey = formatRemoteWorkspaceKey('devbox', '/')
    expect(await listRemoteWorkspaceDir(rootHost, rootKey, '.')).toEqual([
      { name: 'docs', path: 'docs', isDirectory: true },
      { name: 'README.md', path: 'README.md', isDirectory: false },
    ])
  })
})
