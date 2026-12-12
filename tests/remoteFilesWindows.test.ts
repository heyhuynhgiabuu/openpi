import { describe, expect, it, vi } from 'vitest'
import { getRemoteGitFileDiff } from '../electron/git/remoteGit'
import {
  getRemoteWorkspaceFileTree,
  listRemoteWorkspaceDir,
  readRemoteWorkspaceFile,
} from '../electron/ipc/remoteFiles'
import type { ExecutionEnv } from '../electron/pi/durable/remoteEnvManager'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

const WIN_CWD = 'C:\\Users\\me\\proj'
const key = formatRemoteWorkspaceKey('devbox', WIN_CWD)

function makeHost(overrides: Partial<ExecutionEnv>): DurableMainHost {
  // SAFETY: the code under test only calls canonicalPath, fileInfo, readTextFile and listDir.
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
  // SAFETY: remoteFiles only calls getRemoteExecutionEnv on the host.
  return {
    getRemoteExecutionEnv: async () => env,
  } as unknown as DurableMainHost
}

describe('Windows SSH workspace files', () => {
  it('reads a file inside the Windows remoteCwd', async () => {
    const host = makeHost({})
    expect(await readRemoteWorkspaceFile(host, key, 'src/a.md')).toEqual({
      content: 'hello remote',
      size: 12,
      truncated: false,
    })
  })

  it('rejects traversal and canonical escapes outside the Windows root', async () => {
    const host = makeHost({
      canonicalPath: async (p: string) => {
        if (p === 'C:\\Users\\me\\proj\\escape.md') return { ok: true, value: 'D:\\secret.md' }
        return { ok: true, value: p }
      },
    })
    expect(await readRemoteWorkspaceFile(host, key, '..\\secret.md')).toBeNull()
    expect(await readRemoteWorkspaceFile(host, key, 'escape.md')).toBeNull()
  })

  it('lists a directory inside the Windows remoteCwd', async () => {
    const host = makeHost({
      listDir: async () => ({
        ok: true,
        value: [
          { name: 'docs', path: 'docs', kind: 'directory', size: 0, mtimeMs: 1 },
          { name: 'README.md', path: 'README.md', kind: 'file', size: 10, mtimeMs: 1 },
        ],
      }),
    })
    expect(await listRemoteWorkspaceDir(host, key, '.')).toEqual([
      { name: 'docs', path: 'docs', isDirectory: true },
      { name: 'README.md', path: 'README.md', isDirectory: false },
    ])
  })

  it('names the file tree root with the Windows basename', async () => {
    const host = makeHost({
      listDir: async () => ({
        ok: true,
        value: [{ name: 'a.md', path: 'a.md', kind: 'file', size: 10, mtimeMs: 1 }],
      }),
    })
    const tree = await getRemoteWorkspaceFileTree(host, key)
    expect(tree?.rootName).toBe('proj')
  })
})

describe('Windows SSH remote git working file reads', () => {
  function gitHost(files: Record<string, string>): DurableMainHost {
    // SAFETY: remoteGit only calls getRemoteExecutionEnv, and the env only canonicalPath,
    // fileInfo, readTextFile and exec.
    return {
      getRemoteExecutionEnv: vi.fn(async () => ({
        canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
        fileInfo: async (p: string) => {
          const text = files[p]
          if (text === undefined) {
            return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
          }
          return {
            ok: true as const,
            value: { kind: 'file', name: p, size: Buffer.byteLength(text) },
          }
        },
        readTextFile: async (p: string) => {
          const text = files[p]
          if (text === undefined) {
            return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
          }
          return { ok: true as const, value: text }
        },
        exec: async (
          command: string | readonly string[],
          options?: {
            onOutput?: (text: string, ctx: unknown, info: { stream: string }) => void
          }
        ) => {
          const argv = Array.isArray(command) ? command : [command]
          const args = argv.slice(1).join(' ')
          let stdout = ''
          let exitCode = 0
          if (args.startsWith('rev-parse')) {
            exitCode = 128
          } else if (args.startsWith('status')) {
            stdout = '?? a.md'
          } else if (args.startsWith('diff')) {
            stdout = ''
          }
          if (stdout) options?.onOutput?.(stdout, {}, { stream: 'stdout' })
          return { ok: true as const, value: { exitCode } }
        },
      })),
    } as unknown as DurableMainHost
  }

  it('returns untracked file content for a Windows workspace path', async () => {
    const host = gitHost({ 'C:\\Users\\me\\proj\\a.md': 'line1\nline2\n' })
    const diff = await getRemoteGitFileDiff(host, key, 'a.md', { scope: 'unstaged' })
    expect(diff.isNew).toBe(true)
    expect(diff.newContent).toBe('line1\nline2\n')
    expect(diff.totalAdded).toBe(2)
  })
})
