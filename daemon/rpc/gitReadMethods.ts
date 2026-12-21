import { z } from 'zod'
import {
  generateCommitMessageResultSchema,
  gitBranchDiffRequestSchema,
  gitCommitDiffRequestSchema,
  gitDiffRequestSchema,
  gitFileDiffSchema,
  gitHistoryResultSchema,
  gitRefsResultSchema,
  gitStatusResultSchema,
} from '../../src/lib/ipc'
import * as gitHost from '../../electron/git/gitHost'
import { isExistingNonGitDir, isNotGitRepoError } from '../../electron/git/gitInternal'
import { resolveAuthorizedCwd, type AuthorizedCwdDeps } from './authorizedCwd'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, type RpcMethodSpec } from './types'

const cwdOnlySchema = z.object({ cwd: z.string().min(1) }).strict()
const diffSchema = gitDiffRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const branchDiffSchema = gitBranchDiffRequestSchema.extend({ cwd: z.string().min(1) }).strict()
const historySchema = z
  .object({
    cwd: z.string().min(1),
    query: z.string().optional().default(''),
    limit: z.number().int().min(1).max(200).optional().default(100),
  })
  .strict()
const commitDiffSchema = gitCommitDiffRequestSchema.extend({ cwd: z.string().min(1) }).strict()

export function buildGitReadRpcMethods(
  deps: AuthorizedCwdDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })

  return [
    [
      'git.status',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        if (isExistingNonGitDir(cwd)) return null
        try {
          return gitStatusResultSchema.parse(await gitHost.getGitStatus(cwd))
        } catch (err) {
          if (isNotGitRepoError(err)) return null
          throw err
        }
      }),
    ],
    [
      'git.branch',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        if (isExistingNonGitDir(cwd)) return { branch: null }
        try {
          const status = await gitHost.getGitStatus(cwd)
          return { branch: status.branch || null }
        } catch {
          return { branch: null }
        }
      }),
    ],
    [
      'git.diff',
      read(diffSchema, async ({ cwd: rawCwd, path: filePath, scope, baseBranch }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return gitFileDiffSchema.parse(
          await gitHost.getGitFileDiff(cwd, filePath, { scope, baseBranch })
        )
      }),
    ],
    [
      'git.stagedDiff',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return gitHost.getGitStagedDiff(cwd)
      }),
    ],
    [
      'git.branchDiff',
      read(branchDiffSchema, async ({ cwd: rawCwd, baseBranch }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return gitHost.getGitBranchDiff(cwd, baseBranch)
      }),
    ],
    [
      'git.branchBase',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const base = await gitHost.getGitBranchBase(cwd)
        return base ? { base } : null
      }),
    ],
    [
      'git.refs',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return gitRefsResultSchema.parse(await gitHost.getGitRefs(cwd))
      }),
    ],
    [
      'git.history',
      read(historySchema, async ({ cwd: rawCwd, query, limit }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return gitHistoryResultSchema.parse(await gitHost.getGitHistory(cwd, query, limit))
      }),
    ],
    [
      'git.commitDiff',
      read(commitDiffSchema, async ({ cwd: rawCwd, hash, path: filePath }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        try {
          return gitFileDiffSchema.parse(await gitHost.getGitCommitDiff(cwd, hash, filePath))
        } catch {
          return null
        }
      }),
    ],
    [
      'git.remoteUrl',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return gitHost.getGitRemoteUrl(cwd)
      }),
    ],
    [
      'git.generateCommitMessage',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        const status = await gitHost.getGitStatus(cwd)
        const staged = status.files.filter((file) => file.staged)
        return generateCommitMessageResultSchema.parse({
          message: gitHost.generateCommitMessage(staged, undefined),
        })
      }),
    ],
  ]
}
