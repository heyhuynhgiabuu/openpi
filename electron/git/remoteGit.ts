import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { GitFileDiff, GitStatusResult } from '../../src/lib/ipc'
import { parseWorkspaceLocation } from '../../src/lib/workspaceLocation'
import type { DurableMainHost } from '../session/durableMainHost'
import {
  buildRemoteScopedDiff,
  execRemoteGitBounded,
  MAX_GIT_STDOUT_BYTES,
  type RemoteGitContext,
} from './remoteGitDiff'
import {
  buildWorkspaceStatusMap,
  emptyRemoteFileDiff,
  parseRemoteGitStatus,
  sanitizeGitRef,
  sanitizeRelativeGitPath,
} from './remoteGitParse'

export type RemoteEnvProvider = Pick<DurableMainHost, 'getRemoteExecutionEnv'>

async function resolveRemoteGitContext(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string
): Promise<RemoteGitContext | null> {
  if (!durableHost) return null
  const loc = parseWorkspaceLocation(workspaceKey)
  if (loc.kind !== 'remote') return null
  const env = await durableHost.getRemoteExecutionEnv(loc.targetId, loc.remoteCwd)
  const canon = await env.canonicalPath(loc.remoteCwd, BACKGROUND_CONTEXT)
  if (!canon.ok) return null
  const baseCtx: RemoteGitContext = { env, cwd: canon.value, workspaceCwd: canon.value }
  const top = await runRemoteGit(baseCtx, ['rev-parse', '--show-toplevel'])
  const topPath = top.ok ? top.stdout.trim() : ''
  if (topPath) {
    const topCanon = await env.canonicalPath(topPath, BACKGROUND_CONTEXT)
    if (topCanon.ok) return { env, cwd: topCanon.value, workspaceCwd: canon.value }
  }
  return baseCtx
}

async function runRemoteGit(
  ctx: RemoteGitContext,
  args: readonly string[]
): Promise<{ ok: boolean; stdout: string }> {
  const res = await execRemoteGitBounded(ctx, args, MAX_GIT_STDOUT_BYTES)
  return { ok: res.ok, stdout: res.stdout }
}

export async function getRemoteGitStatus(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string
): Promise<GitStatusResult | null> {
  const ctx = await resolveRemoteGitContext(durableHost, workspaceKey)
  if (!ctx) return null
  const statusRes = await runRemoteGit(ctx, [
    'status',
    '--porcelain=v1',
    '--branch',
    '--untracked-files=all',
    '-z',
  ])
  if (!statusRes.ok) return null
  const [unstagedRes, stagedRes, stashRes] = await Promise.all([
    runRemoteGit(ctx, ['diff', '--numstat', '--no-color', '-z']),
    runRemoteGit(ctx, ['diff', '--staged', '--numstat', '--no-color', '-z']),
    runRemoteGit(ctx, ['stash', 'list']),
  ])
  const stashCount = stashRes.ok
    ? stashRes.stdout.split('\n').filter((line) => line.trim().length > 0).length
    : 0
  return parseRemoteGitStatus(
    statusRes.stdout,
    unstagedRes.ok ? unstagedRes.stdout : '',
    stagedRes.ok ? stagedRes.stdout : '',
    stashCount
  )
}

export async function getRemoteGitFileStatusMap(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string
): Promise<Map<string, string> | null> {
  const ctx = await resolveRemoteGitContext(durableHost, workspaceKey)
  if (!ctx) return null
  const res = await runRemoteGit(ctx, ['status', '--porcelain=v1', '--untracked-files=all', '-z'])
  if (!res.ok) return null
  return buildWorkspaceStatusMap(
    parseRemoteGitStatus(res.stdout, '', '', 0).files,
    ctx.cwd,
    ctx.workspaceCwd
  )
}

export async function getRemoteGitBranch(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string
): Promise<string | null> {
  const ctx = await resolveRemoteGitContext(durableHost, workspaceKey)
  if (!ctx) return null
  const res = await runRemoteGit(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!res.ok) return null
  const branch = res.stdout.trim()
  if (!branch) return null
  if (branch === 'HEAD') {
    const sha = await runRemoteGit(ctx, ['rev-parse', '--short', 'HEAD'])
    return sha.ok && sha.stdout.trim() ? sha.stdout.trim() : 'HEAD'
  }
  return branch
}

export async function getRemoteGitBranchBase(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string
): Promise<string | null> {
  const ctx = await resolveRemoteGitContext(durableHost, workspaceKey)
  if (!ctx) return null
  const sym = await runRemoteGit(ctx, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (sym.ok) {
    const trimmed = sym.stdout.trim().replace(/^origin\//, '')
    if (trimmed) return trimmed
  }
  for (const candidate of ['main', 'master']) {
    const check = await runRemoteGit(ctx, ['rev-parse', '--verify', candidate])
    if (check.ok) return candidate
  }
  return null
}

export async function getRemoteGitFileDiff(
  durableHost: RemoteEnvProvider | null,
  workspaceKey: string,
  filePath: string,
  options: { scope?: 'unstaged' | 'staged' | 'branch' | 'auto'; baseBranch?: string } = {}
): Promise<GitFileDiff> {
  const safePath = sanitizeRelativeGitPath(filePath)
  if (!safePath || (options.baseBranch !== undefined && !sanitizeGitRef(options.baseBranch))) {
    return emptyRemoteFileDiff(safePath ?? filePath)
  }
  const ctx = await resolveRemoteGitContext(durableHost, workspaceKey)
  if (!ctx) return emptyRemoteFileDiff(safePath)
  const scope = options.scope ?? 'auto'
  if (scope === 'branch') {
    const base =
      options.baseBranch ?? (await getRemoteGitBranchBase(durableHost, workspaceKey)) ?? 'main'
    return buildRemoteScopedDiff(ctx, safePath, 'branch', base)
  }
  if (scope === 'staged' || scope === 'unstaged') {
    return buildRemoteScopedDiff(ctx, safePath, scope)
  }
  const unstaged = await buildRemoteScopedDiff(ctx, safePath, 'unstaged')
  if (unstaged.rawPatch || unstaged.isNew) return unstaged
  const staged = await buildRemoteScopedDiff(ctx, safePath, 'staged')
  if (staged.rawPatch) return staged
  return emptyRemoteFileDiff(safePath)
}
