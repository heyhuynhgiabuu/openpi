import type { GitFileDiff } from '../../src/lib/ipc'
import {
  gitBranchDiffRequestSchema,
  gitHunkActionSchema,
  gitStagedDiffRequestSchema,
  IPC,
} from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { assertHunkTargetsFile } from './hunkGuard'
import type { GitIpcDeps } from './ipc'
import { assertNotProtected } from './protectedGuard'
import { getRemoteGitBranchBase } from './remoteGit'

function resolveGitCwd(deps: GitIpcDeps): string | null {
  return deps.getCwd() ?? deps.getDeferredWorkspace()
}

export function registerGitHunkIpc(deps: GitIpcDeps): void {
  deps.ipcMain.handle(
    IPC.GIT_STAGED_DIFF,
    async (_event, raw: unknown): Promise<Record<string, GitFileDiff> | null> => {
      gitStagedDiffRequestSchema.parse(raw ?? {})
      const cwd = resolveGitCwd(deps)
      if (!cwd) {
        console.warn('[openpi:git] GIT_STAGED_DIFF no cwd')
        return null
      }
      const git = await deps.getGitHost()
      return git.getGitStagedDiff(cwd)
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_BRANCH_DIFF,
    async (_event, raw: unknown): Promise<Record<string, GitFileDiff> | null> => {
      const parsed = gitBranchDiffRequestSchema.parse(raw ?? {})
      const cwd = resolveGitCwd(deps)
      if (!cwd) {
        console.warn('[openpi:git] GIT_BRANCH_DIFF no cwd')
        return null
      }
      const git = await deps.getGitHost()
      return git.getGitBranchDiff(cwd, parsed.baseBranch)
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_BRANCH_BASE,
    async (_event, raw: unknown): Promise<{ base: string } | null> => {
      gitStagedDiffRequestSchema.parse(raw ?? {})
      const active = deps.getActiveWorkspace?.() ?? null
      if (active && isRemoteWorkspaceKey(active)) {
        const base = await getRemoteGitBranchBase(deps.getDurableMainHost?.() ?? null, active)
        return base ? { base } : null
      }
      const cwd = resolveGitCwd(deps)
      if (!cwd) {
        console.warn('[openpi:git] GIT_BRANCH_BASE no cwd')
        return null
      }
      const git = await deps.getGitHost()
      const base = await git.getGitBranchBase(cwd)
      return base ? { base } : null
    }
  )

  deps.ipcMain.handle(IPC.GIT_STAGE_HUNK, async (_event, raw: unknown) => {
    const parsed = gitHunkActionSchema.parse(raw)
    const cwd = resolveGitCwd(deps)
    if (!cwd) {
      console.warn(`[openpi:git] GIT_STAGE_HUNK no cwd (path=${parsed.path})`)
      throw new Error('No workspace cwd available')
    }
    const { path: filePath, hunkPatch } = parsed
    assertHunkTargetsFile(hunkPatch, filePath)
    assertNotProtected(deps, [filePath], cwd, 'stage a hunk in')
    const git = await deps.getGitHost()
    return git.stageHunk(cwd, filePath, hunkPatch)
  })

  deps.ipcMain.handle(IPC.GIT_UNSTAGE_HUNK, async (_event, raw: unknown) => {
    const parsed = gitHunkActionSchema.parse(raw)
    const cwd = resolveGitCwd(deps)
    if (!cwd) {
      console.warn(`[openpi:git] GIT_UNSTAGE_HUNK no cwd (path=${parsed.path})`)
      throw new Error('No workspace cwd available')
    }
    const { path: filePath, hunkPatch } = parsed
    assertHunkTargetsFile(hunkPatch, filePath)
    const git = await deps.getGitHost()
    return git.unstageHunk(cwd, filePath, hunkPatch)
  })

  deps.ipcMain.handle(IPC.GIT_REVERT_HUNK, async (_event, raw: unknown) => {
    const parsed = gitHunkActionSchema.parse(raw)
    const cwd = resolveGitCwd(deps)
    if (!cwd) {
      console.warn(`[openpi:git] GIT_REVERT_HUNK no cwd (path=${parsed.path})`)
      throw new Error('No workspace cwd available')
    }
    const { path: filePath, hunkPatch } = parsed
    assertHunkTargetsFile(hunkPatch, filePath)
    assertNotProtected(deps, [filePath], cwd, 'revert a hunk in')
    const approved = await deps.confirmHighRiskMutation({
      title: 'Revert hunk?',
      message: 'Confirm hunk revert',
      detail: `This will discard the working-tree changes for this hunk in:

${filePath}

This cannot be undone by OpenPi.`,
    })
    if (!approved) return null
    const git = await deps.getGitHost()
    return git.revertHunk(cwd, filePath, hunkPatch)
  })
}
