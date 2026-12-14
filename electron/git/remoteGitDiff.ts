import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { countContentLines } from '../../src/lib/diffCount'
import type { GitFileDiff } from '../../src/lib/ipc'
import type { ExecutionEnv } from '../pi/durable/remoteEnvManager'
import {
  cutAtLastLine,
  decodeUtf8Prefix,
  MAX_DIFF_PREVIEW_BYTES,
  truncateUnifiedPatch,
} from './gitPatchTruncate'
import { buildRemoteDiffResult, emptyRemoteFileDiff, sanitizeGitRef } from './remoteGitParse'
import { isWithinRemoteRoot, resolveWithinRemoteRoot } from './remotePath'

export const GIT_TIMEOUT_SECONDS = 15
export const MAX_GIT_STDOUT_BYTES = 2 * 1024 * 1024
export const REMOTE_DIFF_READ_LIMIT = MAX_DIFF_PREVIEW_BYTES

export interface RemoteGitContext {
  env: ExecutionEnv
  cwd: string
  workspaceCwd: string
}

export async function execRemoteGitBounded(
  ctx: RemoteGitContext,
  args: readonly string[],
  maxBytes: number,
  options: { truncatePatch?: boolean } = {}
): Promise<{ ok: boolean; stdout: string; truncated: boolean; totalBytes: number }> {
  const controller = new AbortController()
  let stdout = ''
  let bytes = 0
  let totalBytes = 0
  let truncated = false
  const result = await ctx.env.exec(
    ['git', ...args],
    {
      cwd: ctx.cwd,
      timeout: GIT_TIMEOUT_SECONDS,
      onOutput: (text, _ctx, info) => {
        if (info.stream !== 'stdout') return
        const chunkBytes = Buffer.byteLength(text, 'utf8')
        totalBytes += chunkBytes
        if (truncated) return
        if (bytes + chunkBytes > maxBytes) {
          const remaining = maxBytes - bytes
          if (remaining > 0) {
            const prefix = decodeUtf8Prefix(Buffer.from(text, 'utf8'), remaining)
            stdout += prefix
            bytes += Buffer.byteLength(prefix, 'utf8')
          }
          truncated = true
          controller.abort()
          return
        }
        stdout += text
        bytes += chunkBytes
      },
    },
    withAbortSignal(controller.signal, BACKGROUND_CONTEXT)
  )
  if (truncated) {
    const expectedStop =
      (result.ok && result.value.exitCode === 0) || (!result.ok && result.error.code === 'aborted')
    if (!expectedStop || !options.truncatePatch) {
      return { ok: false, stdout: '', truncated: true, totalBytes }
    }
    return {
      ok: true,
      stdout: truncateUnifiedPatch(stdout, maxBytes),
      truncated: true,
      totalBytes,
    }
  }
  if (!result.ok || result.value.exitCode !== 0) {
    return { ok: false, stdout: '', truncated: false, totalBytes }
  }
  return { ok: true, stdout, truncated: false, totalBytes }
}

async function readRemoteGitBlobSize(ctx: RemoteGitContext, spec: string): Promise<number | null> {
  const res = await execRemoteGitBounded(ctx, ['cat-file', '-s', spec], MAX_GIT_STDOUT_BYTES)
  if (!res.ok) return null
  const trimmed = res.stdout.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const size = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(size) ? size : null
}

async function readRemoteGitShow(ctx: RemoteGitContext, spec: string): Promise<string | undefined> {
  const size = await readRemoteGitBlobSize(ctx, spec)
  if (size !== null && size > REMOTE_DIFF_READ_LIMIT) return undefined
  const res = await execRemoteGitBounded(ctx, ['show', spec], MAX_GIT_STDOUT_BYTES)
  if (!res.ok) return undefined
  return Buffer.byteLength(res.stdout, 'utf8') <= REMOTE_DIFF_READ_LIMIT ? res.stdout : undefined
}

async function resolveRemoteWorkingFile(
  ctx: RemoteGitContext,
  relPath: string
): Promise<{ canonicalPath: string; size: number } | null> {
  const target = resolveWithinRemoteRoot(ctx.cwd, relPath)
  if (!target) return null
  const canon = await ctx.env.canonicalPath(target, BACKGROUND_CONTEXT)
  if (!canon.ok || !isWithinRemoteRoot(ctx.cwd, canon.value)) return null
  const info = await ctx.env.fileInfo(canon.value, BACKGROUND_CONTEXT)
  if (!info.ok || info.value.kind !== 'file') return null
  return { canonicalPath: canon.value, size: info.value.size }
}

async function readRemoteWorkingFile(
  ctx: RemoteGitContext,
  relPath: string
): Promise<string | undefined> {
  const file = await resolveRemoteWorkingFile(ctx, relPath)
  if (!file || file.size > REMOTE_DIFF_READ_LIMIT) return undefined
  const read = await ctx.env.readTextFile(file.canonicalPath, BACKGROUND_CONTEXT)
  return read.ok ? read.value : undefined
}

async function readRemoteWorkingPreview(
  ctx: RemoteGitContext,
  relPath: string
): Promise<{ content: string; truncatedFromBytes?: number } | null> {
  const file = await resolveRemoteWorkingFile(ctx, relPath)
  if (!file) return null
  if (file.size <= REMOTE_DIFF_READ_LIMIT) {
    const read = await ctx.env.readTextFile(file.canonicalPath, BACKGROUND_CONTEXT)
    return read.ok ? { content: read.value } : null
  }
  if (typeof ctx.env.openBinaryReader !== 'function') return null
  const opened = await ctx.env.openBinaryReader(
    file.canonicalPath,
    { noFollow: true },
    BACKGROUND_CONTEXT
  )
  if (!opened.ok) return null
  const reader = opened.value
  try {
    const read = await reader.read(0, REMOTE_DIFF_READ_LIMIT, BACKGROUND_CONTEXT)
    if (!read.ok) return null
    return {
      content: cutAtLastLine(decodeUtf8Prefix(read.value)),
      truncatedFromBytes: file.size,
    }
  } finally {
    await reader.close(BACKGROUND_CONTEXT)
  }
}

async function readRemoteUntrackedDiff(
  ctx: RemoteGitContext,
  safePath: string
): Promise<GitFileDiff> {
  const status = await execRemoteGitBounded(
    ctx,
    ['status', '--porcelain=v1', '--', safePath],
    MAX_GIT_STDOUT_BYTES
  )
  if (!status.ok || !status.stdout.startsWith('?? ')) return emptyRemoteFileDiff(safePath)
  const preview = await readRemoteWorkingPreview(ctx, safePath)
  if (!preview) return emptyRemoteFileDiff(safePath)
  const diff: GitFileDiff = {
    path: safePath,
    rawPatch: '',
    oldContent: '',
    newContent: preview.content,
    totalAdded: countContentLines(preview.content),
    totalRemoved: 0,
    isNew: true,
    isDeleted: false,
  }
  if (preview.truncatedFromBytes !== undefined) {
    diff.truncatedFromBytes = preview.truncatedFromBytes
  }
  return diff
}

async function maxRemoteBlobPairBytes(
  ctx: RemoteGitContext,
  oldSpec: string,
  newSpec: string,
  fallbackBytes: number
): Promise<number> {
  const [oldSize, newSize] = await Promise.all([
    readRemoteGitBlobSize(ctx, oldSpec),
    readRemoteGitBlobSize(ctx, newSpec),
  ])
  const known = Math.max(oldSize ?? 0, newSize ?? 0)
  return known > 0 ? known : Math.max(fallbackBytes, REMOTE_DIFF_READ_LIMIT)
}

async function readRemoteTruncatedDiffBytes(
  ctx: RemoteGitContext,
  safePath: string,
  scope: 'unstaged' | 'staged' | 'branch',
  fallbackBytes: number,
  baseRef?: string
): Promise<number> {
  if (scope === 'branch') {
    const ref = baseRef ?? 'HEAD'
    return maxRemoteBlobPairBytes(ctx, `${ref}:${safePath}`, `HEAD:${safePath}`, fallbackBytes)
  }
  if (scope === 'staged') {
    return maxRemoteBlobPairBytes(ctx, `HEAD:${safePath}`, `:0:${safePath}`, fallbackBytes)
  }
  const working = await resolveRemoteWorkingFile(ctx, safePath)
  const indexSize = await readRemoteGitBlobSize(ctx, `:0:${safePath}`)
  const oldSize = indexSize ?? (await readRemoteGitBlobSize(ctx, `HEAD:${safePath}`))
  const known = Math.max(oldSize ?? 0, working?.size ?? 0)
  return known > 0 ? known : Math.max(fallbackBytes, REMOTE_DIFF_READ_LIMIT)
}

async function finalizeRemoteScopedDiff(
  ctx: RemoteGitContext,
  safePath: string,
  scope: 'unstaged' | 'staged' | 'branch',
  diffRes: { stdout: string; truncated: boolean; totalBytes: number },
  allowNew: boolean,
  loadContents: () => Promise<[string | undefined, string | undefined]>,
  baseRef?: string
): Promise<GitFileDiff> {
  if (diffRes.truncated) {
    return {
      ...buildRemoteDiffResult(safePath, diffRes.stdout, undefined, undefined, allowNew),
      truncatedFromBytes: await readRemoteTruncatedDiffBytes(
        ctx,
        safePath,
        scope,
        diffRes.totalBytes,
        baseRef
      ),
    }
  }
  const [oldContent, newContent] = await loadContents()
  return buildRemoteDiffResult(safePath, diffRes.stdout, oldContent, newContent, allowNew)
}

function runRemoteDiff(ctx: RemoteGitContext, extraArgs: readonly string[], safePath: string) {
  return execRemoteGitBounded(
    ctx,
    ['diff', '--no-color', ...extraArgs, '--unified=3', '--', safePath],
    REMOTE_DIFF_READ_LIMIT,
    { truncatePatch: true }
  )
}

export async function buildRemoteScopedDiff(
  ctx: RemoteGitContext,
  safePath: string,
  scope: 'unstaged' | 'staged' | 'branch',
  baseBranch?: string
): Promise<GitFileDiff> {
  if (scope === 'branch') {
    const base = sanitizeGitRef(baseBranch ?? 'main')
    if (!base) return emptyRemoteFileDiff(safePath)
    const diffRes = await runRemoteDiff(ctx, [`${base}...HEAD`], safePath)
    if (!diffRes.ok || !diffRes.stdout.trim()) return emptyRemoteFileDiff(safePath)
    const mergeBaseRes = await execRemoteGitBounded(
      ctx,
      ['merge-base', base, 'HEAD'],
      MAX_GIT_STDOUT_BYTES
    )
    const baseRef = (mergeBaseRes.ok ? sanitizeGitRef(mergeBaseRes.stdout.trim()) : null) ?? base
    return finalizeRemoteScopedDiff(
      ctx,
      safePath,
      'branch',
      diffRes,
      true,
      () =>
        Promise.all([
          readRemoteGitShow(ctx, `${baseRef}:${safePath}`),
          readRemoteGitShow(ctx, `HEAD:${safePath}`),
        ]),
      baseRef
    )
  }

  if (scope === 'staged') {
    const diffRes = await runRemoteDiff(ctx, ['--staged'], safePath)
    if (!diffRes.ok || !diffRes.stdout.trim()) return emptyRemoteFileDiff(safePath)
    return finalizeRemoteScopedDiff(ctx, safePath, 'staged', diffRes, false, () =>
      Promise.all([
        readRemoteGitShow(ctx, `HEAD:${safePath}`),
        readRemoteGitShow(ctx, `:0:${safePath}`),
      ])
    )
  }

  const diffRes = await runRemoteDiff(ctx, [], safePath)
  if (!diffRes.ok || !diffRes.stdout.trim()) return readRemoteUntrackedDiff(ctx, safePath)
  return finalizeRemoteScopedDiff(ctx, safePath, 'unstaged', diffRes, true, () =>
    Promise.all([readRemoteGitShow(ctx, `:0:${safePath}`), readRemoteWorkingFile(ctx, safePath)])
  )
}
