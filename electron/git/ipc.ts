import path from 'node:path'
import type { IpcMain } from 'electron'
import type {
  GenerateCommitMessageResult,
  GitCheckoutBranchResult,
  GitCreateBranchResult,
  GitFileDiff,
  GitHistoryResult,
  GitRefsResult,
  GitStashActionResult,
  GitStatusResult,
  GitSyncResult,
} from '../../src/lib/ipc'
import {
  gitCheckoutBranchResultSchema,
  gitCheckoutBranchSchema,
  gitCommitDiffRequestSchema,
  gitCommitSchema,
  gitCreateBranchResultSchema,
  gitCreateBranchSchema,
  gitDiffRequestSchema,
  generateCommitMessageResultSchema,
  gitDiscardSchema,
  gitFileDiffSchema,
  gitHistoryRequestSchema,
  gitHistoryResultSchema,
  gitRefsResultSchema,
  gitStageSchema,
  gitStashActionResultSchema,
  gitStashActionSchema,
  gitStatusResultSchema,
  gitSyncResultSchema,
  gitSyncSchema,
  gitUnstageSchema,
  IPC,
} from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type * as GitHost from '../git/gitHost'
import { registerFileTreeIpc } from '../ipc/remoteFiles'
import type { filterBlockedPaths as filterProtectedPaths } from '../services/protectedPaths'
import type { DurableMainHost } from '../session/durableMainHost'
import { isExistingNonGitDir, isNotGitRepoError } from './gitInternal'
import { registerGitHunkIpc } from './hunkIpc'
import { getRemoteGitFileDiff, getRemoteGitStatus } from './remoteGit'

interface ConfirmMutationOptions {
  title: string
  message: string
  detail: string
}
export interface GitIpcDeps {
  ipcMain: IpcMain
  getCwd: () => string | null
  getDeferredWorkspace: () => string | null
  getActiveWorkspace?: () => string | null
  getDurableMainHost?: () => DurableMainHost | null
  getGitHost: () => Promise<typeof GitHost>
  restartGitMonitoring: (cwd: string) => Promise<void>
  filterBlockedPaths: typeof filterProtectedPaths
  confirmHighRiskMutation: (options: ConfirmMutationOptions) => Promise<boolean>
  getCommitAgentContext: () => Promise<string | undefined>
}

/** Same cwd resolution as GIT_PANEL_MOUNTED / git poll — avoids status stuck while poll runs. */
function resolveGitCwd(deps: GitIpcDeps): string | null {
  return deps.getCwd() ?? deps.getDeferredWorkspace()
}

export function registerGitIpc(deps: GitIpcDeps): void {
  deps.ipcMain.on(IPC.GIT_PANEL_MOUNTED, () => {
    const cwd = resolveGitCwd(deps)
    console.log('[openpi:git] GIT_PANEL_MOUNTED cwd=', cwd)
    if (!cwd) return
    void deps.restartGitMonitoring(cwd)
  })

  deps.ipcMain.handle(IPC.GIT_STATUS, async (): Promise<GitStatusResult | null> => {
    const active = deps.getActiveWorkspace?.() ?? null
    try {
      if (active && isRemoteWorkspaceKey(active)) {
        const remote = await getRemoteGitStatus(deps.getDurableMainHost?.() ?? null, active)
        return remote ? gitStatusResultSchema.parse(remote) : null
      }
      const cwd = resolveGitCwd(deps)
      if (!cwd || isExistingNonGitDir(cwd)) return null
      const git = await deps.getGitHost()
      return await git.getGitStatus(cwd)
    } catch (err) {
      if (!isNotGitRepoError(err))
        console.error('[openpi:git-status] error', active ?? resolveGitCwd(deps), err)
      return null
    }
  })

  deps.ipcMain.handle(IPC.GIT_DIFF, async (_event, raw: unknown): Promise<GitFileDiff | null> => {
    const parsed = gitDiffRequestSchema.parse(raw)
    const active = deps.getActiveWorkspace?.() ?? null
    if (active && isRemoteWorkspaceKey(active)) {
      try {
        const diff = await getRemoteGitFileDiff(
          deps.getDurableMainHost?.() ?? null,
          active,
          parsed.path,
          { scope: parsed.scope, baseBranch: parsed.baseBranch }
        )
        return gitFileDiffSchema.parse(diff)
      } catch (err) {
        console.error('[openpi:git-diff] remote error', active, err)
        return null
      }
    }
    const cwd = resolveGitCwd(deps)
    if (!cwd) return null
    const git = await deps.getGitHost()
    return git.getGitFileDiff(cwd, parsed.path, {
      scope: parsed.scope,
      baseBranch: parsed.baseBranch,
    })
  })

  deps.ipcMain.handle(IPC.GIT_STAGE, async (_event, raw: unknown): Promise<void> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return
    const { path: filePath } = gitStageSchema.parse(raw)
    const { blocked } = deps.filterBlockedPaths([filePath], cwd)
    if (blocked.length > 0) {
      throw new Error(
        `Cannot stage protected path: ${blocked[0]?.violation.reason ?? 'blocked path'}`
      )
    }
    const git = await deps.getGitHost()
    await git.stageFile(cwd, filePath)
  })
  deps.ipcMain.handle(IPC.GIT_UNSTAGE, async (_event, raw: unknown): Promise<void> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return
    const { path: filePath } = gitUnstageSchema.parse(raw)
    const git = await deps.getGitHost()
    await git.unstageFile(cwd, filePath)
  })

  deps.ipcMain.handle(IPC.GIT_COMMIT, async (_event, raw: unknown): Promise<void> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return
    const { paths, message, push, amend, signoff } = gitCommitSchema.parse(raw)
    const git = await deps.getGitHost()
    const selected = await git.withRenameSources(cwd, paths)
    const { allowed: safePaths, blocked: blockedPaths } = deps.filterBlockedPaths(selected, cwd)
    if (blockedPaths.length > 0) {
      const labels = blockedPaths.map((blockedPath) => path.basename(blockedPath.path)).join(', ')
      throw new Error(`Commit blocked: ${labels} matches a protected path policy.`)
    }
    await git.commitFiles(cwd, safePaths, message, push, { amend, signoff })
  })

  deps.ipcMain.handle(IPC.GIT_DISCARD, async (_event, raw: unknown): Promise<void> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return
    const { path: filePath } = gitDiscardSchema.parse(raw)
    const approved = await deps.confirmHighRiskMutation({
      title: 'Discard file changes?',
      message: 'Confirm destructive Git discard',
      detail: `This will discard local changes for:\n\n${filePath}\n\nThis cannot be undone by OpenPi.`,
    })
    if (!approved) return
    const git = await deps.getGitHost()
    await git.discardFile(cwd, filePath)
  })

  deps.ipcMain.handle(IPC.GIT_SYNC, async (_event, raw: unknown): Promise<GitSyncResult | null> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return null
    const { action } = gitSyncSchema.parse(raw)
    const git = await deps.getGitHost()
    return gitSyncResultSchema.parse(await git.syncRemote(cwd, action))
  })

  deps.ipcMain.handle(IPC.GIT_REFS, async (): Promise<GitRefsResult | null> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return null
    const git = await deps.getGitHost()
    return gitRefsResultSchema.parse(await git.getGitRefs(cwd))
  })

  deps.ipcMain.handle(
    IPC.GIT_HISTORY,
    async (_event, raw: unknown): Promise<GitHistoryResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const { query, limit } = gitHistoryRequestSchema.parse(raw)
      const git = await deps.getGitHost()
      return gitHistoryResultSchema.parse(await git.getGitHistory(cwd, query, limit))
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_COMMIT_DIFF,
    async (_event, raw: unknown): Promise<GitFileDiff | null> => {
      const parsed = gitCommitDiffRequestSchema.parse(raw)
      const cwd = resolveGitCwd(deps)
      if (!cwd) {
        console.warn(`[openpi:git] GIT_COMMIT_DIFF no cwd (hash=${parsed.hash})`)
        return null
      }
      const { hash, path: filePath } = parsed
      const git = await deps.getGitHost()
      try {
        return gitFileDiffSchema.parse(await git.getGitCommitDiff(cwd, hash, filePath))
      } catch {
        return null
      }
    }
  )

  deps.ipcMain.handle(IPC.GIT_REMOTE_URL, async (): Promise<string | null> => {
    const cwd = resolveGitCwd(deps)
    if (!cwd) return null
    const git = await deps.getGitHost()
    return git.getGitRemoteUrl(cwd)
  })

  deps.ipcMain.handle(
    IPC.GIT_CREATE_BRANCH,
    async (_event, raw: unknown): Promise<GitCreateBranchResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const { name } = gitCreateBranchSchema.parse(raw)
      const git = await deps.getGitHost()
      return gitCreateBranchResultSchema.parse(await git.createBranch(cwd, name))
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_STASH_APPLY,
    async (_event, raw: unknown): Promise<GitStashActionResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const { index } = gitStashActionSchema.parse(raw)
      const git = await deps.getGitHost()
      return gitStashActionResultSchema.parse(await git.stashApply(cwd, index))
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_STASH_POP,
    async (_event, raw: unknown): Promise<GitStashActionResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const { index } = gitStashActionSchema.parse(raw)
      const git = await deps.getGitHost()
      return gitStashActionResultSchema.parse(await git.stashPop(cwd, index))
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_STASH_DROP,
    async (_event, raw: unknown): Promise<GitStashActionResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const { index } = gitStashActionSchema.parse(raw)
      const git = await deps.getGitHost()
      return gitStashActionResultSchema.parse(await git.stashDrop(cwd, index))
    }
  )

  deps.ipcMain.handle(
    IPC.GIT_CHECKOUT_BRANCH,
    async (_event, raw: unknown): Promise<GitCheckoutBranchResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const { branch } = gitCheckoutBranchSchema.parse(raw)
      const git = await deps.getGitHost()
      return gitCheckoutBranchResultSchema.parse(await git.checkoutBranch(cwd, branch))
    }
  )

  registerFileTreeIpc({
    ipcMain: deps.ipcMain,
    getLocalCwd: () => resolveGitCwd(deps),
    getActiveWorkspace: deps.getActiveWorkspace,
    getDurableMainHost: deps.getDurableMainHost,
    getGitHost: deps.getGitHost,
  })

  deps.ipcMain.handle(
    IPC.GIT_GENERATE_COMMIT_MSG,
    async (): Promise<GenerateCommitMessageResult | null> => {
      const cwd = resolveGitCwd(deps)
      if (!cwd) return null
      const git = await deps.getGitHost()
      const status = await git.getGitStatus(cwd)
      const staged = status?.files.filter((file) => file.staged) ?? []
      return generateCommitMessageResultSchema.parse({
        message: git.generateCommitMessage(staged, await deps.getCommitAgentContext()),
      })
    }
  )

  registerGitHunkIpc(deps)
}
