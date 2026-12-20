import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { registerGitIpc } from '../electron/git/ipc'
import { IPC } from '../src/lib/ipc'
import { rmDirWithRetry } from './helpers/gitRepo'

type IpcHandler = (event: unknown, raw?: unknown) => unknown
type GitIpcDeps = Parameters<typeof registerGitIpc>[0]

interface StubGitHostMethods {
  getGitStatus?: unknown
  generateCommitMessage?: unknown
  stageFile?: unknown
  withRenameSources?: unknown
  commitFiles?: unknown
  filesUnderPathspecs?: unknown
  getGitFileDiff?: unknown
}

function stubGitHost(host: StubGitHostMethods): GitIpcDeps['getGitHost'] {
  return async () => {
    // SAFETY: each test supplies the GitHost methods its selected handler reaches.
    return host as unknown as Awaited<ReturnType<GitIpcDeps['getGitHost']>>
  }
}

function createDeps(
  handlers: Map<string, IpcHandler>,
  getGitHost: GitIpcDeps['getGitHost'],
  getCommitAgentContext: GitIpcDeps['getCommitAgentContext'] = async () => undefined
): GitIpcDeps {
  const ipcMain = {
    handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
    on: vi.fn(),
  }
  return {
    // SAFETY: registerGitIpc only calls handle() and on() during these tests.
    ipcMain: ipcMain as unknown as GitIpcDeps['ipcMain'],
    getCwd: () => '/main-owned/worktree',
    getDeferredWorkspace: () => null,
    getGitHost,
    restartGitMonitoring: vi.fn(),
    filterBlockedPaths: vi.fn(() => ({ allowed: [], blocked: [] })),
    confirmHighRiskMutation: vi.fn(),
    getCommitAgentContext,
  }
}

describe('Git IPC cwd authorization', () => {
  it('ignores a renderer cwd for status and uses main-owned state', async () => {
    const handlers = new Map<string, IpcHandler>()
    const getGitStatus = vi.fn().mockResolvedValue({ files: [] })
    const deps = createDeps(handlers, stubGitHost({ getGitStatus }))
    registerGitIpc(deps)
    const handler = handlers.get(IPC.GIT_STATUS)
    if (!handler) throw new Error('Expected GIT_STATUS handler')

    await handler({}, '/renderer-controlled')

    expect(getGitStatus).toHaveBeenCalledWith('/main-owned/worktree')
  })

  it('validates generated commit messages at the IPC boundary', async () => {
    const handlers = new Map<string, IpcHandler>()
    const getGitStatus = vi.fn().mockResolvedValue({ files: [] })
    const generateCommitMessage = vi.fn().mockReturnValue(42)
    const deps = createDeps(
      handlers,
      stubGitHost({ getGitStatus, generateCommitMessage }),
      vi.fn().mockResolvedValue(undefined)
    )
    registerGitIpc(deps)
    const handler = handlers.get(IPC.GIT_GENERATE_COMMIT_MSG)
    if (!handler) throw new Error('Expected GIT_GENERATE_COMMIT_MSG handler')

    await expect(handler({}, undefined)).rejects.toThrow()
    expect(generateCommitMessage).toHaveBeenCalledWith([], undefined)
  })

  it('silences expected not-a-git-repository errors in GIT_STATUS while logging unexpected ones', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const handlers = new Map<string, IpcHandler>()
      const getGitStatus = vi
        .fn()
        .mockRejectedValueOnce(
          new Error('fatal: not a git repository (or any of the parent directories): .git')
        )
        .mockRejectedValueOnce(new Error('permission denied'))
      registerGitIpc(createDeps(handlers, stubGitHost({ getGitStatus })))
      const handler = handlers.get(IPC.GIT_STATUS)
      if (!handler) throw new Error('Expected GIT_STATUS handler')

      await expect(handler({})).resolves.toBeNull()
      expect(errorSpy).not.toHaveBeenCalled()

      await expect(handler({})).resolves.toBeNull()
      expect(errorSpy).toHaveBeenCalledOnce()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('short-circuits GIT_STATUS to null without invoking git on an existing non-git directory', async () => {
    const nonGitDir = mkdtempSync(join(tmpdir(), 'openpi-git-ipc-nongit-'))
    try {
      const handlers = new Map<string, IpcHandler>()
      const getGitStatus = vi.fn().mockResolvedValue({ files: [] })
      const deps = {
        ...createDeps(handlers, stubGitHost({ getGitStatus })),
        getCwd: () => nonGitDir,
      }
      registerGitIpc(deps)
      const handler = handlers.get(IPC.GIT_STATUS)
      if (!handler) throw new Error('Expected GIT_STATUS handler')

      await expect(handler({})).resolves.toBeNull()
      expect(getGitStatus).not.toHaveBeenCalled()
    } finally {
      rmDirWithRetry(nonGitDir)
    }
  })

  it('resolves protected-path checks against the main-owned cwd', async () => {
    const handlers = new Map<string, IpcHandler>()
    const stageFile = vi.fn().mockResolvedValue(undefined)
    const filterBlockedPaths = vi.fn(() => ({ allowed: ['a.ts'], blocked: [] }))
    registerGitIpc({
      ...createDeps(
        handlers,
        stubGitHost({ stageFile, filesUnderPathspecs: vi.fn().mockResolvedValue([]) })
      ),
      filterBlockedPaths,
    })
    const stageHandler = handlers.get(IPC.GIT_STAGE)
    if (!stageHandler) throw new Error('Expected GIT_STAGE handler')

    await stageHandler({}, { path: 'a.ts' })

    expect(filterBlockedPaths).toHaveBeenCalledWith(['a.ts'], '/main-owned/worktree')
    expect(stageFile).toHaveBeenCalled()
  })

  it('runs the protected-path check on a selected rename source as well', async () => {
    const handlers = new Map<string, IpcHandler>()
    const withRenameSources = vi.fn().mockResolvedValue(['notes.txt', '.env'])
    const commitFiles = vi.fn()
    const deps = createDeps(
      handlers,
      stubGitHost({
        withRenameSources,
        commitFiles,
        filesUnderPathspecs: vi.fn().mockResolvedValue([]),
      })
    )
    deps.filterBlockedPaths = vi.fn(() => ({
      allowed: ['notes.txt'],
      blocked: [{ path: '.env', violation: { reason: 'protected' } }],
    })) as unknown as GitIpcDeps['filterBlockedPaths']
    registerGitIpc(deps)
    const handler = handlers.get(IPC.GIT_COMMIT)
    if (!handler) throw new Error('Expected GIT_COMMIT handler')

    await expect(handler({}, { paths: ['notes.txt'], message: 'rename' })).rejects.toThrow(
      /Cannot commit protected path \.env/
    )
    expect(withRenameSources).toHaveBeenCalledWith('/main-owned/worktree', ['notes.txt'])
    expect(deps.filterBlockedPaths).toHaveBeenCalledWith(
      ['notes.txt', '.env'],
      '/main-owned/worktree'
    )
    expect(commitFiles).not.toHaveBeenCalled()
  })
})

describe('GIT_DIFF local result validation', () => {
  it('parses a valid diff and strips unknown keys', async () => {
    const handlers = new Map<string, IpcHandler>()
    const getGitFileDiff = vi.fn().mockResolvedValue({
      path: 'a.ts',
      rawPatch: 'patch',
      totalAdded: 1,
      totalRemoved: 0,
      isNew: false,
      isDeleted: false,
      truncatedFromBytes: 5,
      extra: 'stripped',
    })
    const deps = createDeps(handlers, stubGitHost({ getGitFileDiff }))
    registerGitIpc(deps)
    const handler = handlers.get(IPC.GIT_DIFF)
    if (!handler) throw new Error('Expected GIT_DIFF handler')
    const result = await handler({}, { path: 'a.ts' })
    expect(result).toEqual({
      path: 'a.ts',
      rawPatch: 'patch',
      totalAdded: 1,
      totalRemoved: 0,
      isNew: false,
      isDeleted: false,
      truncatedFromBytes: 5,
    })
  })

  it('rejects when the git host returns an invalid diff', async () => {
    const handlers = new Map<string, IpcHandler>()
    const getGitFileDiff = vi.fn().mockResolvedValue({
      path: 'a.ts',
      rawPatch: 'patch',
      totalAdded: 'x',
      totalRemoved: 0,
      isNew: false,
      isDeleted: false,
    })
    const deps = createDeps(handlers, stubGitHost({ getGitFileDiff }))
    registerGitIpc(deps)
    const handler = handlers.get(IPC.GIT_DIFF)
    if (!handler) throw new Error('Expected GIT_DIFF handler')
    await expect(handler({}, { path: 'a.ts' })).rejects.toThrow()
  })
})
