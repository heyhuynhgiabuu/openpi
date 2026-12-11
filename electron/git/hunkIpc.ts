import path from 'node:path'
import type { GitFileDiff } from '../../src/lib/ipc'
import {
  gitBranchDiffRequestSchema,
  gitHunkActionSchema,
  gitStagedDiffRequestSchema,
  IPC,
} from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { GitIpcDeps } from './ipc'
import { getRemoteGitBranchBase } from './remoteGit'

function resolveGitCwd(deps: GitIpcDeps): string | null {
  return deps.getCwd() ?? deps.getDeferredWorkspace()
}

/**
 * Verify that a hunk patch's `+++ b/<path>` (or `--- a/<path>` for renames/new
 * files) matches the requested filePath. Defends against a compromised renderer
 * shipping a patch that targets a different file than the user clicked on.
 */
function assertHunkTargetsFile(hunkPatch: string, filePath: string): void {
  const normalizedExpected = filePath.replace(/^\.\//, '')
  const pathSegments = normalizedExpected.split('/')
  if (
    normalizedExpected.length === 0 ||
    normalizedExpected !== normalizedExpected.trim() ||
    path.isAbsolute(normalizedExpected) ||
    path.win32.isAbsolute(normalizedExpected) ||
    normalizedExpected.includes('\\') ||
    pathSegments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error(`Hunk patch has an unsafe file path: ${filePath}`)
  }
  const lines = hunkPatch.split(/\r?\n/)
  const diffHeaders = lines.filter((line) => line.startsWith('diff --git '))
  if (diffHeaders.length !== 1) {
    throw new Error('Hunk patch must target exactly one file')
  }
  const expectedDiffHeader = `diff --git a/${normalizedExpected} b/${normalizedExpected}`
  if (diffHeaders[0] !== expectedDiffHeader) {
    throw new Error('Hunk patch diff header does not match the requested file')
  }
  let sawOldPath = false
  let sawNewPath = false
  for (const line of lines) {
    if (line.startsWith('diff --git ')) continue
    if (line.startsWith('new file mode') || line.startsWith('deleted file mode')) {
      // Allowed; target check still applies below
    }
    if (line.startsWith('rename from ')) {
      const src = line.slice('rename from '.length).trim()
      if (src !== normalizedExpected) {
        throw new Error(
          `Hunk patch rename source does not match requested file (expected ${normalizedExpected}, got ${src})`
        )
      }
      continue
    }
    if (line.startsWith('rename to ')) {
      const dst = line.slice('rename to '.length).trim()
      if (dst !== normalizedExpected) {
        throw new Error(
          `Hunk patch rename target does not match requested file (expected ${normalizedExpected}, got ${dst})`
        )
      }
      sawNewPath = true
      continue
    }
    if (line.startsWith('--- ')) {
      const src = line.slice(4).trim()
      if (src !== '/dev/null' && src !== `a/${normalizedExpected}`) {
        throw new Error(
          `Hunk patch source path does not match requested file (expected ${normalizedExpected}, got ${src})`
        )
      }
      sawOldPath = true
      continue
    }
    if (line.startsWith('+++ ')) {
      const dst = line.slice(4).trim()
      if (dst === '/dev/null') {
        sawNewPath = true
        continue
      }
      if (!dst.startsWith('b/')) {
        throw new Error(`Malformed hunk patch: missing b/ prefix on +++ line (got ${dst})`)
      }
      if (dst.slice(2) !== normalizedExpected) {
        throw new Error(
          `Hunk patch target path does not match requested file (expected ${normalizedExpected}, got ${dst.slice(2)})`
        )
      }
      sawNewPath = true
    }
  }
  if (!sawOldPath || !sawNewPath) {
    throw new Error('Hunk patch is missing an old or new file header')
  }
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
    const { blocked } = deps.filterBlockedPaths([filePath], cwd)
    if (blocked.length > 0) {
      throw new Error(
        `Cannot stage hunk in protected path: ${blocked[0]?.violation.reason ?? 'blocked'}`
      )
    }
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
    const approved = await deps.confirmHighRiskMutation({
      title: 'Revert hunk?',
      message: 'Confirm hunk revert',
      detail: `This will discard the working-tree changes for this hunk in:

${filePath}

This cannot be undone by OpenPi.`,
    })
    if (!approved) return null
    const { blocked } = deps.filterBlockedPaths([filePath], cwd)
    if (blocked.length > 0) {
      throw new Error(
        `Cannot revert hunk in protected path: ${blocked[0]?.violation.reason ?? 'blocked'}`
      )
    }
    const git = await deps.getGitHost()
    return git.revertHunk(cwd, filePath, hunkPatch)
  })
}
