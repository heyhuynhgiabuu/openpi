import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { countContentLines } from '../../src/lib/diffCount'
import type { GitFileDiff, GitStatusResult } from '../../src/lib/ipc'
import { parseWorkspaceLocation } from '../../src/lib/workspaceLocation'
import type { ExecutionEnv } from '../pi/durable/remoteEnvManager'
import type { DurableMainHost } from '../session/durableMainHost'
import {
  buildRemoteDiffResult,
  buildWorkspaceStatusMap,
  emptyRemoteFileDiff,
  parseRemoteGitStatus,
  sanitizeGitRef,
  sanitizeRelativeGitPath,
} from './remoteGitParse'

const GIT_TIMEOUT_MS = 15_000
const MAX_GIT_STDOUT_BYTES = 2 * 1024 * 1024
const REMOTE_DIFF_READ_LIMIT = 500_000

export type RemoteEnvProvider = Pick<DurableMainHost, 'getRemoteExecutionEnv'>

interface RemoteGitContext {
  env: ExecutionEnv
  cwd: string
  workspaceCwd: string
}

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
  let stdout = ''
  let bytes = 0
  let truncated = false
  const result = await ctx.env.exec(
    ['git', ...args],
    {
      cwd: ctx.cwd,
      timeout: GIT_TIMEOUT_MS,
      onOutput: (text, _ctx, info) => {
        if (info.stream !== 'stdout') return
        if (truncated) return
        const nextBytes = Buffer.byteLength(text, 'utf8')
        if (bytes + nextBytes > MAX_GIT_STDOUT_BYTES) {
          truncated = true
          return
        }
        stdout += text
        bytes += nextBytes
      },
    },
    BACKGROUND_CONTEXT
  )
  if (truncated || !result.ok || result.value.exitCode !== 0) {
    return { ok: false, stdout: truncated ? '' : stdout }
  }
  return { ok: true, stdout }
}

async function readRemoteGitShow(ctx: RemoteGitContext, spec: string): Promise<string | undefined> {
  const res = await runRemoteGit(ctx, ['show', spec])
  if (!res.ok) return undefined
  return Buffer.byteLength(res.stdout, 'utf8') <= REMOTE_DIFF_READ_LIMIT ? res.stdout : undefined
}

async function readRemoteWorkingFile(
  ctx: RemoteGitContext,
  relPath: string
): Promise<string | undefined> {
  const target = path.posix.resolve(ctx.cwd, relPath)
  const canon = await ctx.env.canonicalPath(target, BACKGROUND_CONTEXT)
  if (!canon.ok) return undefined
  const normRoot = path.posix.normalize(ctx.cwd).replace(/\/+$/, '') || '/'
  const normTarget = path.posix.normalize(canon.value).replace(/\/+$/, '') || '/'
  const insideRoot =
    normRoot === '/'
      ? normTarget.startsWith('/')
      : normTarget === normRoot || normTarget.startsWith(`${normRoot}/`)
  if (!insideRoot) return undefined
  const info = await ctx.env.fileInfo(canon.value, BACKGROUND_CONTEXT)
  if (!info.ok || info.value.kind !== 'file' || info.value.size > REMOTE_DIFF_READ_LIMIT) {
    return undefined
  }
  const read = await ctx.env.readTextFile(canon.value, BACKGROUND_CONTEXT)
  return read.ok ? read.value : undefined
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

async function readRemoteUntrackedDiff(
  ctx: RemoteGitContext,
  safePath: string
): Promise<GitFileDiff> {
  const status = await runRemoteGit(ctx, ['status', '--porcelain=v1', '--', safePath])
  if (!status.ok || !status.stdout.startsWith('?? ')) return emptyRemoteFileDiff(safePath)
  const working = await readRemoteWorkingFile(ctx, safePath)
  if (working === undefined) return emptyRemoteFileDiff(safePath)
  return {
    path: safePath,
    rawPatch: '',
    oldContent: '',
    newContent: working,
    totalAdded: countContentLines(working),
    totalRemoved: 0,
    isNew: true,
    isDeleted: false,
  }
}

async function buildScopedDiff(
  ctx: RemoteGitContext,
  safePath: string,
  scope: 'unstaged' | 'staged' | 'branch',
  baseBranch?: string
): Promise<GitFileDiff> {
  if (scope === 'branch') {
    const base = sanitizeGitRef(baseBranch ?? 'main')
    if (!base) return emptyRemoteFileDiff(safePath)
    const diffRes = await runRemoteGit(ctx, [
      'diff',
      '--no-color',
      `${base}...HEAD`,
      '--unified=3',
      '--',
      safePath,
    ])
    if (!diffRes.ok || !diffRes.stdout.trim()) return emptyRemoteFileDiff(safePath)
    const mergeBaseRes = await runRemoteGit(ctx, ['merge-base', base, 'HEAD'])
    const baseRef = (mergeBaseRes.ok ? sanitizeGitRef(mergeBaseRes.stdout.trim()) : null) ?? base
    const [oldContent, newContent] = await Promise.all([
      readRemoteGitShow(ctx, `${baseRef}:${safePath}`),
      readRemoteGitShow(ctx, `HEAD:${safePath}`),
    ])
    return buildRemoteDiffResult(safePath, diffRes.stdout, oldContent, newContent, true)
  }

  if (scope === 'staged') {
    const diffRes = await runRemoteGit(ctx, [
      'diff',
      '--no-color',
      '--staged',
      '--unified=3',
      '--',
      safePath,
    ])
    if (!diffRes.ok || !diffRes.stdout.trim()) return emptyRemoteFileDiff(safePath)
    const [oldContent, newContent] = await Promise.all([
      readRemoteGitShow(ctx, `HEAD:${safePath}`),
      readRemoteGitShow(ctx, `:0:${safePath}`),
    ])
    return buildRemoteDiffResult(safePath, diffRes.stdout, oldContent, newContent, false)
  }

  const diffRes = await runRemoteGit(ctx, ['diff', '--no-color', '--unified=3', '--', safePath])
  if (!diffRes.ok || !diffRes.stdout.trim()) return readRemoteUntrackedDiff(ctx, safePath)
  const [oldContent, newContent] = await Promise.all([
    readRemoteGitShow(ctx, `:0:${safePath}`),
    readRemoteWorkingFile(ctx, safePath),
  ])
  return buildRemoteDiffResult(safePath, diffRes.stdout, oldContent, newContent, true)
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
    return buildScopedDiff(ctx, safePath, 'branch', base)
  }
  if (scope === 'staged' || scope === 'unstaged') {
    return buildScopedDiff(ctx, safePath, scope)
  }
  const unstaged = await buildScopedDiff(ctx, safePath, 'unstaged')
  if (unstaged.rawPatch || unstaged.isNew) return unstaged
  const staged = await buildScopedDiff(ctx, safePath, 'staged')
  if (staged.rawPatch) return staged
  return emptyRemoteFileDiff(safePath)
}
