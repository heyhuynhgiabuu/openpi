import path from 'node:path'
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
import { isPathInside } from '../hostConfig'
import { resolveAuthorizedCwd, type AuthorizedCwdDeps } from './authorizedCwd'
import { assertRemoteReadAllowed, isRemoteReadBlocked } from './fileHelpers'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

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

function assertGitReadAllowed(cwd: string, relPath: string): void {
  const full = path.resolve(cwd, relPath)
  if (!isPathInside(cwd, full)) {
    throw new RpcError(403, 'forbidden_path', 'Refusing to read outside workspace')
  }
  assertRemoteReadAllowed(full, cwd)
}

function filterDiffMap<T>(cwd: string, map: Record<string, T> | null): Record<string, T> | null {
  if (!map) return null
  const out: Record<string, T> = {}
  for (const [key, value] of Object.entries(map)) {
    const full = path.resolve(cwd, key)
    if (isPathInside(cwd, full) && !isRemoteReadBlocked(full, cwd)) out[key] = value
  }
  return out
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return trimmed
}

function stripProtectedPatchSections(rawPatch: string, cwd: string): string {
  if (!rawPatch.includes('diff --git ')) return rawPatch
  const sections = rawPatch.split(/(?=^diff --git )/m)
  const kept: string[] = []
  for (const section of sections) {
    if (!section.startsWith('diff --git ')) {
      kept.push(section)
      continue
    }
    const headerMatch = /^diff --git ("?(?:a\/)[^"\n]+"?|\S+)\s+("?(?:b\/)[^"\n]+"?|\S+)/.exec(
      section
    )
    if (!headerMatch) continue
    const paths = [headerMatch[1], headerMatch[2]].map((p) =>
      unquoteGitPath(p).replace(/^[ab]\//, '')
    )
    for (const line of section.split('\n')) {
      const m = /^(?:rename|copy) (?:from|to) (.+)$/.exec(line)
      if (m) paths.push(unquoteGitPath(m[1]))
    }
    const blocked = paths.some((rel) => {
      const full = path.resolve(cwd, rel)
      return !isPathInside(cwd, full) || isRemoteReadBlocked(full, cwd)
    })
    if (!blocked) kept.push(section)
  }
  return kept.join('')
}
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
        assertGitReadAllowed(cwd, filePath)
        return gitFileDiffSchema.parse(
          await gitHost.getGitFileDiff(cwd, filePath, { scope, baseBranch })
        )
      }),
    ],
    [
      'git.stagedDiff',
      read(cwdOnlySchema, async ({ cwd: rawCwd }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return filterDiffMap(cwd, await gitHost.getGitStagedDiff(cwd))
      }),
    ],
    [
      'git.branchDiff',
      read(branchDiffSchema, async ({ cwd: rawCwd, baseBranch }) => {
        const { cwd } = await resolveAuthorizedCwd(deps, rawCwd)
        return filterDiffMap(cwd, await gitHost.getGitBranchDiff(cwd, baseBranch))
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
        if (filePath !== undefined) assertGitReadAllowed(cwd, filePath)
        try {
          const diff = gitFileDiffSchema.parse(await gitHost.getGitCommitDiff(cwd, hash, filePath))
          if (filePath !== undefined) return diff
          const rawPatch = stripProtectedPatchSections(diff.rawPatch, cwd)
          return rawPatch === diff.rawPatch
            ? diff
            : { ...diff, rawPatch, oldContent: undefined, newContent: undefined }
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
