import { describe, expect, it, vi } from 'vitest'
import { registerGitIpc } from '../electron/git/ipc'
import { filterBlockedPaths } from '../electron/services/protectedPaths'
import { IPC } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => unknown
type GitIpcDeps = Parameters<typeof registerGitIpc>[0]

const CWD = '/main-owned/worktree'
const PROTECTED = '.git/config'

function hunkFor(file: string): string {
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-a\n+b\n`
}

function setup() {
  const handlers = new Map<string, IpcHandler>()
  const git = {
    discardFile: vi.fn().mockResolvedValue(undefined),
    unstageFile: vi.fn().mockResolvedValue(undefined),
    revertHunk: vi.fn().mockResolvedValue(null),
    unstageHunk: vi.fn().mockResolvedValue(null),
  }
  const confirm = vi.fn().mockResolvedValue(true)
  const ipcMain = {
    handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
    on: vi.fn(),
  }
  registerGitIpc({
    // SAFETY: registerGitIpc only calls handle() and on() during these tests.
    ipcMain: ipcMain as unknown as GitIpcDeps['ipcMain'],
    getCwd: () => CWD,
    getDeferredWorkspace: () => null,
    // SAFETY: each test reaches only the GitHost methods stubbed above.
    getGitHost: async () => git as unknown as Awaited<ReturnType<GitIpcDeps['getGitHost']>>,
    restartGitMonitoring: vi.fn(),
    filterBlockedPaths,
    confirmHighRiskMutation: confirm,
    getCommitAgentContext: async () => undefined,
  })
  const handler = (channel: string): IpcHandler => {
    const found = handlers.get(channel)
    if (!found) throw new Error(`Expected ${channel} handler`)
    return found
  }
  return { git, confirm, handler }
}

describe('Git IPC protected-path guard', () => {
  it('refuses to discard a protected path before asking for confirmation', async () => {
    const { git, confirm, handler } = setup()

    await expect(handler(IPC.GIT_DISCARD)({}, { path: PROTECTED })).rejects.toThrow(
      /Cannot discard changes in protected path/
    )
    expect(confirm).not.toHaveBeenCalled()
    expect(git.discardFile).not.toHaveBeenCalled()
  })

  it('still discards an ordinary path after confirmation', async () => {
    const { git, confirm, handler } = setup()

    await handler(IPC.GIT_DISCARD)({}, { path: 'src/a.ts' })

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(git.discardFile).toHaveBeenCalledWith(CWD, 'src/a.ts')
  })

  it('refuses to revert a hunk in a protected path before asking for confirmation', async () => {
    const { git, confirm, handler } = setup()

    await expect(
      handler(IPC.GIT_REVERT_HUNK)({}, { path: PROTECTED, hunkPatch: hunkFor(PROTECTED) })
    ).rejects.toThrow(/Cannot revert a hunk in protected path/)
    expect(confirm).not.toHaveBeenCalled()
    expect(git.revertHunk).not.toHaveBeenCalled()
  })

  it('lets a protected path be unstaged, file or hunk, since that only touches the index', async () => {
    const { git, handler } = setup()

    await handler(IPC.GIT_UNSTAGE)({}, { path: PROTECTED })
    await handler(IPC.GIT_UNSTAGE_HUNK)({}, { path: PROTECTED, hunkPatch: hunkFor(PROTECTED) })

    expect(git.unstageFile).toHaveBeenCalledWith(CWD, PROTECTED)
    expect(git.unstageHunk).toHaveBeenCalledWith(CWD, PROTECTED, hunkFor(PROTECTED))
  })
})
