import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import simpleGit from 'simple-git'
import { z } from 'zod'
import { assertSafeBranchName } from '../../server/git/gitRef'
import {
  createWorktree,
  generateWorktreeBranchName,
  generateWorktreePath,
  getWorktreeStoreDir,
  isWorktree,
  removeWorktree,
} from '../../server/git/worktree'
import { checkProtectedPath } from '../../server/services/protectedPaths'
import { BackgroundOpError } from '../../server/session/durableBackgroundOps'
import { deleteSessionWorktree, upsertSessionWorktree } from '../../server/session/worktreeStore'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { isPathInside } from '../hostConfig'
import type { SessionRpcDeps } from './sessionMethods'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

const createWorktreeSchema = z
  .object({
    cwd: z.string().trim().min(1).max(4096),
    baseBranch: z.string().trim().min(1).max(256).optional(),
    model: z
      .object({
        provider: z.string().trim().min(1).max(128),
        modelId: z.string().trim().min(1).max(256),
      })
      .strict()
      .optional(),
    thinkingLevel: z.string().trim().min(1).max(32).optional(),
    executionBackend: z.enum(['local', 'gondolin']).optional(),
  })
  .strict()

function canonicalOrResolved(target: string): string {
  const abs = path.resolve(target)
  try {
    return fs.realpathSync.native(abs)
  } catch {
    return abs
  }
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw new RpcError(403, 'forbidden_worktree_store', 'Cannot inspect worktree store path')
  }
}

function assertStoreBoundary(candidate: string, canonicalDataDir: string): void {
  if (
    path.parse(candidate).root === candidate ||
    isPathInside(canonicalDataDir, candidate) ||
    isPathInside(candidate, canonicalDataDir) ||
    checkProtectedPath(candidate) !== null
  ) {
    throw new RpcError(403, 'forbidden_worktree_store', 'Worktree store directory is not allowed')
  }
}

function assertOwnedNonSymlinkDir(stat: fs.Stats, label: string, allowRoot = false): void {
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new RpcError(403, 'forbidden_worktree_store', `${label} must be a non-symlink directory`)
  }
  if (typeof process.getuid === 'function') {
    const uidOk = stat.uid === process.getuid() || (allowRoot && stat.uid === 0)
    if (!uidOk) {
      throw new RpcError(403, 'forbidden_worktree_store', `${label} must be owned by current user`)
    }
    if ((stat.mode & 0o002) !== 0 && (stat.mode & 0o1000) === 0) {
      throw new RpcError(
        403,
        'forbidden_worktree_store',
        `${label} must not be world-writable without sticky bit`
      )
    }
  }
}

function assertCanonicalParentChain(startDir: string): void {
  let cursor = startDir
  for (;;) {
    let stat: fs.Stats
    try {
      stat = fs.statSync(cursor)
    } catch {
      throw new RpcError(403, 'forbidden_worktree_store', 'Cannot inspect worktree store parent')
    }
    assertOwnedNonSymlinkDir(stat, 'Worktree store parent directory', true)
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
}

function resolveValidatedStoreDir(
  rawDir: string,
  dataDir: string
): {
  canonicalDataDir: string
  canonicalStoreDir: string
} {
  const canonicalDataDir = canonicalOrResolved(dataDir)
  const rawStoreDir = path.resolve(rawDir)
  assertStoreBoundary(rawStoreDir, canonicalDataDir)

  const existing = lstatOrNull(rawStoreDir)
  if (existing) {
    assertOwnedNonSymlinkDir(existing, 'Worktree store directory')
    assertCanonicalParentChain(canonicalOrResolved(path.dirname(rawStoreDir)))
  } else {
    let cursor = path.dirname(rawStoreDir)
    while (cursor !== path.dirname(cursor)) {
      const ancestor = lstatOrNull(cursor)
      if (ancestor) {
        assertOwnedNonSymlinkDir(ancestor, 'Worktree store ancestor directory')
        let realCursor: string
        let realStat: fs.Stats
        try {
          realCursor = fs.realpathSync.native(cursor)
          realStat = fs.statSync(realCursor)
        } catch {
          throw new RpcError(
            403,
            'forbidden_worktree_store',
            'Worktree store ancestor directory cannot be resolved'
          )
        }
        assertOwnedNonSymlinkDir(realStat, 'Worktree store ancestor directory')
        if (
          path.parse(realCursor).root === realCursor ||
          isPathInside(canonicalDataDir, realCursor) ||
          checkProtectedPath(realCursor) !== null
        ) {
          throw new RpcError(
            403,
            'forbidden_worktree_store',
            'Worktree store ancestor directory is not allowed'
          )
        }
        assertCanonicalParentChain(path.dirname(realCursor))
        break
      }
      cursor = path.dirname(cursor)
    }
    fs.mkdirSync(rawStoreDir, { recursive: true, mode: 0o700 })
    const postStat = lstatOrNull(rawStoreDir)
    if (!postStat) {
      throw new RpcError(403, 'forbidden_worktree_store', 'Worktree store directory missing')
    }
    assertOwnedNonSymlinkDir(postStat, 'Worktree store directory')
  }

  const canonicalStoreDir = fs.realpathSync.native(rawStoreDir)
  assertStoreBoundary(canonicalStoreDir, canonicalDataDir)
  return { canonicalDataDir, canonicalStoreDir }
}

export function buildCreateWorktreeSessionMethod(
  deps: SessionRpcDeps,
  createLimiter: { tryAcquire: (deviceId: number) => boolean },
  assertRegisteredWorkspace: (deps: SessionRpcDeps, rawCwd: string) => Promise<string>
): [string, RpcMethodSpec] {
  return [
    'sessions.createWorktree',
    defineRpcMethod({
      access: 'mutate',
      maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
      schema: createWorktreeSchema,
      handler: async (input, ctx) => {
        if (!createLimiter.tryAcquire(ctx.deviceId)) {
          throw new RpcError(429, 'rate_limited', 'Too many sessions created recently')
        }
        if (isRemoteWorkspaceKey(input.cwd)) {
          throw new RpcError(
            400,
            'remote_worktree_unsupported',
            'Git worktrees are not supported for remote workspaces'
          )
        }
        const canonical = await assertRegisteredWorkspace(deps, input.cwd)
        if (!isWorktree(canonical)) {
          throw new RpcError(400, 'not_a_git_repo', 'Workspace is not a Git repository root')
        }
        let baseBranch: string
        try {
          baseBranch = input.baseBranch ? assertSafeBranchName(input.baseBranch) : 'HEAD'
        } catch {
          throw new RpcError(400, 'invalid_branch', 'Invalid base branch name')
        }
        const { canonicalDataDir, canonicalStoreDir } = resolveValidatedStoreDir(
          deps.worktreeStoreDir ?? getWorktreeStoreDir(),
          deps.dataDir
        )
        const threadId = crypto.randomBytes(4).toString('hex')
        const worktreePath = generateWorktreePath(canonical, threadId, canonicalStoreDir)
        if (
          path.dirname(worktreePath) !== canonicalStoreDir ||
          lstatOrNull(worktreePath) !== null
        ) {
          throw new RpcError(403, 'forbidden_worktree_store', 'Invalid worktree target path')
        }
        let wt: { worktreePath: string; branchName: string }
        try {
          wt = await createWorktree({
            repoPath: canonical,
            baseBranch,
            worktreePath,
            branchName: generateWorktreeBranchName(threadId),
          })
        } catch {
          throw new RpcError(400, 'worktree_create_failed', 'Failed to create Git worktree')
        }

        let canonicalWorktreePath = wt.worktreePath
        let created: Awaited<ReturnType<typeof deps.host.createBackgroundConversation>> | null =
          null
        try {
          canonicalWorktreePath = fs.realpathSync.native(wt.worktreePath)
          if (
            !isPathInside(canonicalStoreDir, canonicalWorktreePath) ||
            isPathInside(canonicalDataDir, canonicalWorktreePath)
          ) {
            throw new RpcError(
              403,
              'forbidden_worktree_store',
              'Worktree path escaped allowed store directory'
            )
          }
          created = await deps.host.createBackgroundConversation({
            cwd: canonicalWorktreePath,
            workspacePath: canonical,
            model: input.model,
            thinkingLevel: input.thinkingLevel,
            executionBackend: input.executionBackend,
          })
          await upsertSessionWorktree(deps.sessionIndex.database, {
            sessionPath: created.sessionPath,
            rootCwd: canonical,
            worktreePath: canonicalWorktreePath,
            branchName: wt.branchName,
            createdAt: Date.now(),
          })
          await deps.sessionIndex.refreshWorktreeRoots()
          if (deps.sessionIndex.isWorkspaceTrusted(canonicalWorktreePath)) {
            await deps.host.onWorkspaceTrustChanged(canonicalWorktreePath).catch(() => undefined)
          }
          deps.onSessionIndexChanged()
          return { ...created, rootCwd: canonical, worktreeBranch: wt.branchName }
        } catch (error) {
          await removeWorktree(canonical, canonicalWorktreePath, { force: true }).catch(
            () => undefined
          )
          await simpleGit({ baseDir: canonical })
            .raw(['branch', '-D', wt.branchName])
            .catch(() => undefined)
          if (created) {
            await deleteSessionWorktree(deps.sessionIndex.database, created.sessionPath).catch(
              () => undefined
            )
            await deps.sessionIndex
              .markDurableSessionsDeleted([created.sessionPath], new Date().toISOString(), [
                created.sessionPath,
              ])
              .catch(() => undefined)
            await deps.sessionIndex.refreshWorktreeRoots().catch(() => undefined)
            await deps.host.onWorkspaceTrustChanged(canonicalWorktreePath).catch(() => undefined)
            try {
              deps.onSessionIndexChanged()
            } catch {
              // Preserve the original failure during rollback.
            }
          }
          if (error instanceof BackgroundOpError || error instanceof RpcError) throw error
          throw new RpcError(400, 'create_failed', 'Failed to create worktree conversation')
        }
      },
    }),
  ]
}
