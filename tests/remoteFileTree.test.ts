import { describe, expect, it, vi } from 'vitest'
import { registerGitIpc } from '../electron/git/ipc'
import { buildFileTreeFromListing, getRemoteWorkspaceFileTree } from '../electron/ipc/remoteFiles'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import { IPC } from '../src/lib/ipc'

describe('Phase 9.2 SSH remote file tree', () => {
  it('builds a sorted nested FileTreeResult, skipping ignored dirs and bounding depth/nodes', () => {
    const tree = buildFileTreeFromListing(
      'app',
      [
        { path: 'README.md', kind: 'file' },
        { path: 'src/index.ts', kind: 'file' },
        { path: 'src', kind: 'directory' },
        { path: 'src/utils/format.ts', kind: 'file' },
        { path: 'node_modules/pkg/index.js', kind: 'file' },
        { path: '.git/HEAD', kind: 'file' },
        { path: 'link-file', kind: 'symlink' },
        { path: 'a/b/c/d/too-deep.ts', kind: 'file' },
      ],
      3,
      50
    )

    expect(tree.rootName).toBe('app')
    // Directories come before files, sorted alphabetically.
    expect(tree.children.map((n) => `${n.isDir ? 'd' : 'f'}:${n.name}`)).toEqual([
      'd:src',
      'f:link-file',
      'f:README.md',
    ])
    const srcNode = tree.children[0]
    expect(srcNode?.children?.map((n) => `${n.isDir ? 'd' : 'f'}:${n.name}`)).toEqual([
      'd:utils',
      'f:index.ts',
    ])
    expect(srcNode?.children?.[0]?.children).toEqual([
      { name: 'format.ts', path: 'src/utils/format.ts', isDir: false },
    ])
  })

  it('fetches remote file tree via single-RPC listFiles()', async () => {
    const listFiles = vi.fn(async () => ({
      ok: true as const,
      value: {
        entries: [
          { path: 'src', kind: 'directory' },
          { path: 'src/app.ts', kind: 'file' },
          { path: 'package.json', kind: 'file' },
        ],
        truncated: false,
      },
    }))
    const durableHost = {
      getRemoteExecutionEnv: vi.fn(async () => ({
        canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
        listFiles,
      })),
    } as unknown as DurableMainHost

    const tree = await getRemoteWorkspaceFileTree(durableHost, 'ssh://prod-box/srv/app')
    expect(tree).toEqual({
      rootName: 'app',
      children: [
        {
          name: 'src',
          path: 'src',
          isDir: true,
          children: [{ name: 'app.ts', path: 'src/app.ts', isDir: false }],
        },
        { name: 'package.json', path: 'package.json', isDir: false },
      ],
    })
    expect(listFiles).toHaveBeenCalledTimes(1)
  })

  it('falls back to single-level listDir when daemon reports listFiles not_supported', async () => {
    const durableHost = {
      getRemoteExecutionEnv: vi.fn(async () => ({
        canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
        listFiles: async () => ({
          ok: false as const,
          error: { code: 'not_supported', message: 'unsupported' },
        }),
        listDir: async () => ({
          ok: true as const,
          value: [
            { name: 'docs', kind: 'directory' },
            { name: 'README.md', kind: 'file' },
          ],
        }),
      })),
    } as unknown as DurableMainHost

    const tree = await getRemoteWorkspaceFileTree(durableHost, 'ssh://prod-box/srv/app')
    expect(tree).toEqual({
      rootName: 'app',
      children: [
        { name: 'docs', path: 'docs', isDir: true, children: [] },
        { name: 'README.md', path: 'README.md', isDir: false },
      ],
    })
  })

  it('returns null when canonicalPath fails', async () => {
    const durableHost = {
      getRemoteExecutionEnv: vi.fn(async () => ({
        canonicalPath: async () => ({
          ok: false as const,
          error: { code: 'not_found', message: 'missing' },
        }),
      })),
    } as unknown as DurableMainHost

    expect(await getRemoteWorkspaceFileTree(durableHost, 'ssh://prod-box/srv/missing')).toBeNull()
  })

  it('routes IPC.GIT_FILE_TREE for ssh:// while keeping Git mutations strictly localOnly', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    const getGitHost = vi.fn()
    const durableHost = {
      getRemoteExecutionEnv: vi.fn(async () => ({
        canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
        listFiles: async () => ({
          ok: true as const,
          value: { entries: [{ path: 'README.md', kind: 'file' }], truncated: false },
        }),
      })),
    } as unknown as DurableMainHost

    registerGitIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, raw?: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        },
        on: vi.fn(),
      } as unknown as Parameters<typeof registerGitIpc>[0]['ipcMain'],
      getCwd: () => null,
      getDeferredWorkspace: () => null,
      getActiveWorkspace: () => 'ssh://prod-box/srv/app',
      getDurableMainHost: () => durableHost,
      getGitHost,
      restartGitMonitoring: vi.fn(),
      filterBlockedPaths: vi.fn((paths) => ({ allowed: paths, blocked: [] })),
      confirmHighRiskMutation: vi.fn(async () => false),
      getCommitAgentContext: vi.fn(async () => undefined),
    })

    const fileTreeHandler = handlers.get(IPC.GIT_FILE_TREE)
    const checkoutHandler = handlers.get(IPC.GIT_CHECKOUT_BRANCH)
    expect(fileTreeHandler).toBeDefined()
    expect(checkoutHandler).toBeDefined()

    const tree = await fileTreeHandler?.({})
    expect(tree).toEqual({
      rootName: 'app',
      children: [{ name: 'README.md', path: 'README.md', isDir: false }],
    })
    // Local git host is never called for remote workspace file tree or git mutations.
    expect(await checkoutHandler?.({}, { branch: 'main' })).toBeNull()
    expect(getGitHost).not.toHaveBeenCalled()
  })

  it('returns plain local file tree when getGitStatus fails on a non-git directory', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    const getGitHost = vi.fn(async () => ({
      getFileTree: vi.fn(() => ({
        rootName: 'admin',
        children: [
          { name: 'dev', path: 'dev', isDir: true, children: [] },
          { name: '.zshrc', path: '.zshrc', isDir: false },
        ],
      })),
      getGitStatus: vi.fn(async () => {
        throw new Error('fatal: not a git repository (or any of the parent directories): .git')
      }),
    }))

    registerGitIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, raw?: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        },
        on: vi.fn(),
      } as unknown as Parameters<typeof registerGitIpc>[0]['ipcMain'],
      getCwd: () => '/Users/admin',
      getDeferredWorkspace: () => null,
      getActiveWorkspace: () => '/Users/admin',
      getGitHost: getGitHost as unknown as Parameters<typeof registerGitIpc>[0]['getGitHost'],
      restartGitMonitoring: vi.fn(),
      filterBlockedPaths: vi.fn((paths) => ({ allowed: paths, blocked: [] })),
      confirmHighRiskMutation: vi.fn(async () => false),
      getCommitAgentContext: vi.fn(async () => undefined),
    })

    const fileTreeHandler = handlers.get(IPC.GIT_FILE_TREE)
    expect(fileTreeHandler).toBeDefined()
    await expect(fileTreeHandler?.({})).resolves.toEqual({
      rootName: 'admin',
      children: [
        { name: 'dev', path: 'dev', isDir: true, children: [] },
        { name: '.zshrc', path: '.zshrc', isDir: false },
      ],
    })
  })
})
