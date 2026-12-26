import fs from 'node:fs'
import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import {
  err,
  FileError,
  ok,
  type BinaryReader,
  type ExecutionEnv,
  type FileInfo,
  type Result,
  type TextLine,
  type TextLineReader,
} from '@earendil-works/pi-durable/env'
import { checkProtectedPath } from '../../services/protectedPaths'
import { assertNoSymlinkComponents } from '../../services/workspacePath'
import { GUEST_WORKSPACE, isGondolinShadowedVfsPath } from './gondolinPolicy'

export const O_NOFOLLOW_FLAG = fs.constants.O_NOFOLLOW ?? 0
const O_NONBLOCK_FLAG = fs.constants.O_NONBLOCK ?? 0
const OPEN_READ_FLAGS = fs.constants.O_RDONLY | O_NOFOLLOW_FLAG | O_NONBLOCK_FLAG

export function closeQuietly(fd: number): void {
  try {
    fs.closeSync(fd)
  } catch {
    // Already closed.
  }
}

export function isInsideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function toGuestSubpath(root: string, target: string): string {
  const rel = path.relative(root, target)
  if (!rel) return GUEST_WORKSPACE
  return path.posix.join(GUEST_WORKSPACE, rel.split(path.sep).join(path.posix.sep))
}

export function mapFsError(error: unknown, rawPath: string): FileError {
  if (error instanceof FileError) return error
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'ENOENT') return new FileError('not_found', message, rawPath)
  if (code === 'EISDIR') return new FileError('is_directory', message, rawPath)
  if (code === 'ENOTDIR') return new FileError('not_directory', message, rawPath)
  if (code === 'ELOOP' || code === 'EMLINK' || code === 'EACCES' || code === 'EPERM') {
    return new FileError('permission_denied', message, rawPath)
  }
  if (code === 'EINVAL') return new FileError('invalid', message, rawPath)
  return new FileError('unknown', message, rawPath)
}

export function verifyRealTarget(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string
): FileError | null {
  try {
    assertNoSymlinkComponents(canonicalWorkspace, hostPath, 'read')
    const realTarget = fs.realpathSync(hostPath)
    if (!isInsideRoot(canonicalWorkspace, realTarget)) {
      return new FileError('permission_denied', 'Path escapes Gondolin workspace', rawPath)
    }
    const violation = checkProtectedPath(realTarget, canonicalWorkspace)
    if (violation && (violation.level === 'hard' || violation.level === 'scope')) {
      return new FileError('permission_denied', `Gondolin jail: ${violation.reason}`, rawPath)
    }
    if (isGondolinShadowedVfsPath(toGuestSubpath(canonicalWorkspace, realTarget))) {
      return new FileError('permission_denied', 'Gondolin jail: shadowed path is blocked', rawPath)
    }
    return null
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
      return mapFsError(error, rawPath)
    }
    return new FileError(
      'permission_denied',
      error instanceof Error ? error.message : 'Symlink verification failed',
      rawPath
    )
  }
}

function safeOpenReadFd(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string
): Result<{ fd: number; stat: fs.Stats }, FileError> {
  try {
    assertNoSymlinkComponents(canonicalWorkspace, hostPath, 'read')
  } catch (error) {
    return err(
      new FileError(
        'permission_denied',
        error instanceof Error ? error.message : String(error),
        rawPath
      )
    )
  }
  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(hostPath)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
  if (lstat.isSymbolicLink()) {
    return err(
      new FileError('permission_denied', 'Symlink read rejected in Gondolin jail', rawPath)
    )
  }
  if (lstat.isDirectory()) {
    return err(new FileError('is_directory', 'EISDIR: target is a directory', rawPath))
  }
  if (!lstat.isFile()) return err(new FileError('invalid', 'Unsupported file type', rawPath))
  let fd: number
  try {
    fd = fs.openSync(hostPath, OPEN_READ_FLAGS)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
  try {
    const openedStat = fs.fstatSync(fd)
    const verifyErr = verifyRealTarget(canonicalWorkspace, hostPath, rawPath)
    if (
      verifyErr ||
      !openedStat.isFile() ||
      openedStat.dev !== lstat.dev ||
      openedStat.ino !== lstat.ino
    ) {
      closeQuietly(fd)
      return err(
        verifyErr ??
          new FileError('permission_denied', 'File changed during open in Gondolin jail', rawPath)
      )
    }
    return ok({ fd, stat: openedStat })
  } catch (error) {
    closeQuietly(fd)
    return err(mapFsError(error, rawPath))
  }
}

export function safeReadBinaryFile(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  context: Context
): Result<Uint8Array, FileError> {
  if (context.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', rawPath))
  const opened = safeOpenReadFd(canonicalWorkspace, hostPath, rawPath)
  if (!opened.ok) return opened
  try {
    return ok(new Uint8Array(fs.readFileSync(opened.value.fd)))
  } catch (error) {
    return err(mapFsError(error, rawPath))
  } finally {
    closeQuietly(opened.value.fd)
  }
}

export function safeReadTextFile(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  context: Context
): Result<string, FileError> {
  const bytes = safeReadBinaryFile(canonicalWorkspace, hostPath, rawPath, context)
  return bytes.ok ? ok(new TextDecoder().decode(bytes.value)) : bytes
}

export function safeOpenTextLineReader(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  context: Context
): Result<TextLineReader, FileError> {
  const text = safeReadTextFile(canonicalWorkspace, hostPath, rawPath, context)
  if (!text.ok) return text
  const parts: TextLine[] = []
  const raw = text.value
  let start = 0
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) === 10) {
      const end = i > start && raw.charCodeAt(i - 1) === 13 ? i - 1 : i
      parts.push({ text: raw.slice(start, end), terminated: true })
      start = i + 1
    }
  }
  if (start < raw.length) parts.push({ text: raw.slice(start), terminated: false })
  let idx = 0
  return ok({
    async readLine(ctx) {
      if (ctx.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', rawPath))
      return ok(idx < parts.length ? parts[idx++] : undefined)
    },
    async close() {
      idx = parts.length
    },
  })
}

export function safeReadTextLines(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  opts: { maxLines?: number } | undefined,
  context: Context
): Result<string[], FileError> {
  if (opts?.maxLines !== undefined && opts.maxLines <= 0) return ok([])
  const text = safeReadTextFile(canonicalWorkspace, hostPath, rawPath, context)
  if (!text.ok) return text
  const lines = text.value.length === 0 ? [] : text.value.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '' && text.value.endsWith('\n')) lines.pop()
  return ok(opts?.maxLines !== undefined ? lines.slice(0, opts.maxLines) : lines)
}

export async function safeOpenBinaryReader(
  inner: ExecutionEnv,
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  opts: { noFollow?: boolean } | undefined,
  context: Context
): Promise<Result<BinaryReader, FileError>> {
  const preCheck = verifyRealTarget(canonicalWorkspace, hostPath, rawPath)
  if (preCheck) return err(preCheck)
  let preStat: fs.Stats
  try {
    preStat = fs.lstatSync(hostPath)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
  const opened = await inner.openBinaryReader(hostPath, { ...opts, noFollow: true }, context)
  if (!opened.ok) return opened
  const postErr = verifyRealTarget(canonicalWorkspace, hostPath, rawPath)
  let postStat: fs.Stats | null = null
  try {
    postStat = fs.lstatSync(hostPath)
  } catch {
    postStat = null
  }
  if (postErr || !postStat || postStat.dev !== preStat.dev || postStat.ino !== preStat.ino) {
    await opened.value.close(context).catch(() => undefined)
    return err(
      postErr ??
        new FileError('permission_denied', 'File changed during open in Gondolin jail', rawPath)
    )
  }
  return opened
}

export function safeFileInfo(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string
): Result<FileInfo, FileError> {
  try {
    assertNoSymlinkComponents(canonicalWorkspace, hostPath, 'read')
  } catch (error) {
    return err(
      new FileError(
        'permission_denied',
        error instanceof Error ? error.message : String(error),
        rawPath
      )
    )
  }
  try {
    const stat = fs.lstatSync(hostPath)
    if (stat.isSymbolicLink()) {
      return err(new FileError('permission_denied', 'Symlink rejected in Gondolin jail', rawPath))
    }
    const kind = stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : null
    if (!kind) return err(new FileError('invalid', 'Unsupported file type', rawPath))
    return ok({
      name: path.basename(hostPath),
      path: hostPath,
      kind,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    })
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
}
