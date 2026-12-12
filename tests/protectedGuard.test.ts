import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { filesUnderPathspecs } from '../electron/git/gitCommitScope'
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

function setup(reached: string[] = []) {
  const handlers = new Map<string, IpcHandler>()
  const git = {
    filesUnderPathspecs: vi.fn().mockResolvedValue(reached),
    stageFile: vi.fn().mockResolvedValue(undefined),
    withRenameSources: vi.fn(async (_cwd: string, paths: string[]) => paths),
    commitFiles: vi.fn().mockResolvedValue(undefined),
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

  it('refuses a directory whose contents include a protected path, before any confirm', async () => {
    const nested = 'vendor/lib/.git/config'
    const { git, confirm, handler } = setup([nested])

    await expect(handler(IPC.GIT_DISCARD)({}, { path: 'vendor' })).rejects.toThrow(
      `Cannot discard changes in protected path ${nested}`
    )
    await expect(handler(IPC.GIT_STAGE)({}, { path: 'vendor' })).rejects.toThrow(
      `Cannot stage protected path ${nested}`
    )
    await expect(
      handler(IPC.GIT_COMMIT)({}, { paths: ['vendor'], message: 'vendor' })
    ).rejects.toThrow(`Cannot commit protected path ${nested}`)
    expect(git.filesUnderPathspecs).toHaveBeenCalledWith(CWD, ['vendor'])
    expect(confirm).not.toHaveBeenCalled()
    expect(git.discardFile).not.toHaveBeenCalled()
    expect(git.stageFile).not.toHaveBeenCalled()
    expect(git.commitFiles).not.toHaveBeenCalled()
  })

  it('lets a protected path be unstaged, file or hunk, since that only touches the index', async () => {
    const { git, handler } = setup()

    await handler(IPC.GIT_UNSTAGE)({}, { path: PROTECTED })
    await handler(IPC.GIT_UNSTAGE_HUNK)({}, { path: PROTECTED, hunkPatch: hunkFor(PROTECTED) })

    expect(git.unstageFile).toHaveBeenCalledWith(CWD, PROTECTED)
    expect(git.unstageHunk).toHaveBeenCalledWith(CWD, PROTECTED, hunkFor(PROTECTED))
  })
})

describe('filesUnderPathspecs', () => {
  const git = (cwd: string, args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

  it('lists tracked (even deleted), untracked and ignored files under a directory', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'openpi-reach-'))
    try {
      git(repo, ['init', '-b', 'main'])
      mkdirSync(join(repo, 'cfg', 'deep'), { recursive: true })
      writeFileSync(join(repo, '.gitignore'), 'cfg/*.log\nsecrets/\n')
      writeFileSync(join(repo, 'cfg', 'tracked.json'), '{}\n')
      writeFileSync(join(repo, 'cfg', 'gone.json'), '{}\n')
      writeFileSync(join(repo, 'cfg[1]'), 'brackets\n')
      writeFileSync(join(repo, 'cfg1'), 'plain\n')
      git(repo, ['add', '--', '.gitignore', 'cfg', ':(literal)cfg[1]', 'cfg1'])
      git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init'])
      unlinkSync(join(repo, 'cfg', 'gone.json'))
      writeFileSync(join(repo, 'cfg', 'deep', 'new.txt'), 'new\n')
      writeFileSync(join(repo, 'cfg', 'noise.log'), 'ignored\n')
      mkdirSync(join(repo, 'secrets', 'sub'), { recursive: true })
      writeFileSync(join(repo, 'secrets', 'sub', 'key.pem'), 'k\n')

      expect((await filesUnderPathspecs(repo, ['cfg'])).sort()).toEqual([
        'cfg/deep/new.txt',
        'cfg/gone.json',
        'cfg/noise.log',
        'cfg/tracked.json',
      ])
      // An ignored directory: staging it falls back to `git add --force`, which reaches these.
      expect(await filesUnderPathspecs(repo, ['secrets'])).toEqual(['secrets/sub/key.pem'])
      // Literal pathspecs: `cfg[1]` names that one file; as a glob it would match `cfg1`.
      expect(await filesUnderPathspecs(repo, ['cfg[1]'])).toEqual(['cfg[1]'])
      expect(await filesUnderPathspecs(repo, [])).toEqual([])
    } finally {
      rmSync(repo, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  }, 60_000)
})
