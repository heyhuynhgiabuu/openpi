import { z } from 'zod'
import {
  gitCheckoutBranchResultSchema,
  gitCheckoutBranchSchema,
  gitCommitSchema,
  gitCreateBranchResultSchema,
  gitCreateBranchSchema,
  gitDiscardSchema,
  gitHunkActionSchema,
  gitStageSchema,
  gitStashActionResultSchema,
  gitStashActionSchema,
  gitSyncResultSchema,
  gitSyncSchema,
  gitUnstageSchema,
} from '../../src/lib/ipc'
import * as gitHost from '../../electron/git/gitHost'
import { assertSafeGitPathspec } from '../../electron/git/gitInternal'
import { assertHunkTargetsFile } from '../../electron/git/hunkGuard'
import { assertNotProtected, assertReachNotProtected } from '../../electron/git/protectedGuard'
import { filterBlockedPaths } from '../../electron/services/protectedPaths'
import { resolveAuthorizedCwd, type AuthorizedCwdDeps } from './authorizedCwd'
import { buildGitReadRpcMethods } from './gitReadMethods'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface GitRpcDeps extends AuthorizedCwdDeps {
  readonly onGitStatusChanged?: (cwd: string, status: unknown) => void
  readonly onFileTreeChanged?: (cwd: string) => void
}

const HUNK_MAX_BODY_BYTES = 2 * 1024 * 1024
const stageSchema = gitStageSchema.extend({ cwd: z.string().min(1) }).strict()
const unstageSchema = gitUnstageSchema.extend({ cwd: z.string().min(1) }).strict()
const commitSchema = gitCommitSchema.extend({ cwd: z.string().min(1) }).strict()
const discardSchema = gitDiscardSchema.extend({ cwd: z.string().min(1) }).strict()
const syncSchema = gitSyncSchema.extend({ cwd: z.string().min(1) }).strict()
const createBranchSchema = gitCreateBranchSchema.extend({ cwd: z.string().min(1) }).strict()
const checkoutBranchSchema = gitCheckoutBranchSchema.extend({ cwd: z.string().min(1) }).strict()
const stashSchema = gitStashActionSchema.extend({ cwd: z.string().min(1) }).strict()
const hunkSchema = gitHunkActionSchema.extend({ cwd: z.string().min(1) }).strict()

const guardDeps = { filterBlockedPaths }

function guardCall(fn: () => void): void {
  try {
    fn()
  } catch (err) {
    throw new RpcError(403, 'forbidden_path', err instanceof Error ? err.message : 'Blocked path')
  }
}

function assertPathspecsSafe(paths: readonly string[]): void {
  try {
    for (const p of paths) assertSafeGitPathspec(p)
  } catch (err) {
    throw new RpcError(400, 'invalid_path', err instanceof Error ? err.message : 'Invalid path')
  }
}

async function emitGitStatus(deps: GitRpcDeps, cwd: string, treeChanged = false): Promise<void> {
  if (treeChanged) deps.onFileTreeChanged?.(cwd)
  if (!deps.onGitStatusChanged) return
  try {
    deps.onGitStatusChanged(cwd, await gitHost.getGitStatus(cwd))
  } catch {
    // Non-fatal best-effort status broadcast.
  }
}

export function buildGitRpcMethods(deps: GitRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  const mutate = <T extends z.ZodTypeAny>(
    schema: T,
    handler: RpcMethodSpec<T>['handler'],
    maxBodyBytes = DEFAULT_RPC_MAX_BODY_BYTES
  ) => defineRpcMethod({ access: 'mutate', maxBodyBytes, schema, handler })

  return [
    ...buildGitReadRpcMethods(deps),
    [
      'git.stage',
      mutate(stageSchema, async ({ cwd: rawCwd, path: filePath }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        assertPathspecsSafe([filePath])
        await assertReachNotProtected(guardDeps, gitHost, [filePath], cwd, 'stage').catch((err) => {
          if (err instanceof Error && /^Cannot stage protected path/i.test(err.message)) {
            throw new RpcError(403, 'protected_path', err.message)
          }
          throw err
        })
        await gitHost.stageFile(cwd, filePath)
        await emitGitStatus(deps, cwd)
        return { ok: true }
      }),
    ],
    [
      'git.unstage',
      mutate(unstageSchema, async ({ cwd: rawCwd, path: filePath }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        await gitHost.unstageFile(cwd, filePath)
        await emitGitStatus(deps, cwd)
        return { ok: true }
      }),
    ],
    [
      'git.commit',
      mutate(commitSchema, async ({ cwd: rawCwd, paths, message, push, amend, signoff }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        assertPathspecsSafe(paths)
        const selected = await gitHost.withRenameSources(cwd, paths)
        assertPathspecsSafe(selected)
        await assertReachNotProtected(guardDeps, gitHost, selected, cwd, 'commit').catch((err) => {
          if (err instanceof Error && /^Cannot commit protected path/i.test(err.message)) {
            throw new RpcError(403, 'protected_path', err.message)
          }
          throw err
        })
        await gitHost.commitFiles(cwd, selected, message, push, { amend, signoff })
        await emitGitStatus(deps, cwd, true)
        return { ok: true }
      }),
    ],
    [
      'git.stageHunk',
      mutate(
        hunkSchema,
        async ({ cwd: rawCwd, path: filePath, hunkPatch }) => {
          const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
          guardCall(() => assertHunkTargetsFile(hunkPatch, filePath))
          guardCall(() => assertNotProtected(guardDeps, [filePath], cwd, 'stage a hunk in'))
          const res = await gitHost.stageHunk(cwd, filePath, hunkPatch)
          await emitGitStatus(deps, cwd)
          return res
        },
        HUNK_MAX_BODY_BYTES
      ),
    ],
    [
      'git.unstageHunk',
      mutate(
        hunkSchema,
        async ({ cwd: rawCwd, path: filePath, hunkPatch }) => {
          const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
          guardCall(() => assertHunkTargetsFile(hunkPatch, filePath))
          const res = await gitHost.unstageHunk(cwd, filePath, hunkPatch)
          await emitGitStatus(deps, cwd)
          return res
        },
        HUNK_MAX_BODY_BYTES
      ),
    ],
    [
      'git.discard',
      mutate(discardSchema, () => {
        throw new RpcError(
          403,
          'confirmation_required',
          'Discarding working-tree changes requires desktop confirmation'
        )
      }),
    ],
    [
      'git.revertHunk',
      mutate(
        hunkSchema,
        () => {
          throw new RpcError(
            403,
            'confirmation_required',
            'Reverting a hunk requires desktop confirmation'
          )
        },
        HUNK_MAX_BODY_BYTES
      ),
    ],
    [
      'git.sync',
      mutate(syncSchema, async ({ cwd: rawCwd, action }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const res = gitSyncResultSchema.parse(await gitHost.syncRemote(cwd, action))
        await emitGitStatus(deps, cwd, action === 'pull' || action === 'pull-rebase')
        return res
      }),
    ],
    [
      'git.createBranch',
      mutate(createBranchSchema, async ({ cwd: rawCwd, name }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const res = gitCreateBranchResultSchema.parse(await gitHost.createBranch(cwd, name))
        await emitGitStatus(deps, cwd, true)
        return res
      }),
    ],
    [
      'git.checkoutBranch',
      mutate(checkoutBranchSchema, async ({ cwd: rawCwd, branch }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const res = gitCheckoutBranchResultSchema.parse(await gitHost.checkoutBranch(cwd, branch))
        await emitGitStatus(deps, cwd, true)
        return res
      }),
    ],
    [
      'git.stashApply',
      mutate(stashSchema, async ({ cwd: rawCwd, index }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const res = gitStashActionResultSchema.parse(await gitHost.stashApply(cwd, index))
        await emitGitStatus(deps, cwd, true)
        return res
      }),
    ],
    [
      'git.stashPop',
      mutate(stashSchema, async ({ cwd: rawCwd, index }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const res = gitStashActionResultSchema.parse(await gitHost.stashPop(cwd, index))
        await emitGitStatus(deps, cwd, true)
        return res
      }),
    ],
    [
      'git.stashDrop',
      mutate(stashSchema, async ({ cwd: rawCwd, index }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const res = gitStashActionResultSchema.parse(await gitHost.stashDrop(cwd, index))
        await emitGitStatus(deps, cwd)
        return res
      }),
    ],
  ]
}
