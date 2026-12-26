import fs from 'node:fs'
import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import { err, FileError, ok, type ExecutionEnv, type Result } from '@earendil-works/pi-durable/env'
import { checkProtectedPath } from '../../services/protectedPaths'
import { assertNoSymlinkComponents } from '../../services/workspacePath'
import { isGondolinShadowedSegment } from './gondolinPolicy'
import {
  closeQuietly,
  isInsideRoot,
  mapFsError,
  O_NOFOLLOW_FLAG,
  verifyRealTarget,
} from './gondolinSafeFs'

function ensureSafeParentDirs(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string
): FileError | null {
  const parent = path.dirname(hostPath)
  if (!isInsideRoot(canonicalWorkspace, parent)) {
    return new FileError('permission_denied', 'Parent escapes Gondolin workspace', rawPath)
  }
  const rel = path.relative(canonicalWorkspace, parent)
  if (!rel) return null
  let cursor = canonicalWorkspace
  for (const seg of rel.split(path.sep)) {
    if (isGondolinShadowedSegment(seg)) {
      return new FileError('permission_denied', 'Cannot write inside shadowed path', rawPath)
    }
    cursor = path.join(cursor, seg)
    try {
      const st = fs.lstatSync(cursor)
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return new FileError(
          'permission_denied',
          'Refusing symlink or non-directory parent',
          rawPath
        )
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code !== 'ENOENT') return mapFsError(error, rawPath)
      try {
        fs.mkdirSync(cursor)
      } catch (mkdirErr) {
        const mCode =
          mkdirErr && typeof mkdirErr === 'object' && 'code' in mkdirErr ? mkdirErr.code : undefined
        if (mCode !== 'EEXIST') return mapFsError(mkdirErr, rawPath)
        let st: fs.Stats
        try {
          st = fs.lstatSync(cursor)
        } catch (lstatErr) {
          return mapFsError(lstatErr, rawPath)
        }
        if (st.isSymbolicLink() || !st.isDirectory()) {
          return new FileError(
            'permission_denied',
            'Refusing symlink or non-directory parent',
            rawPath
          )
        }
      }
    }
  }
  return null
}

export function safeWriteFile(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  content: string | Uint8Array,
  append: boolean,
  context: Context
): Result<void, FileError> {
  if (context.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', rawPath))
  const parentErr = ensureSafeParentDirs(canonicalWorkspace, hostPath, rawPath)
  if (parentErr) return err(parentErr)
  let existingStat: fs.Stats | null = null
  try {
    existingStat = fs.lstatSync(hostPath)
    if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
      return err(new FileError('permission_denied', 'Refusing symlink or non-file write', rawPath))
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') return err(mapFsError(error, rawPath))
  }
  const flags = existingStat
    ? fs.constants.O_WRONLY | (append ? fs.constants.O_APPEND : 0) | O_NOFOLLOW_FLAG
    : fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW_FLAG
  let fd: number
  try {
    fd = fs.openSync(hostPath, flags, 0o644)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
  try {
    const openedStat = fs.fstatSync(fd)
    const verifyErr = verifyRealTarget(canonicalWorkspace, hostPath, rawPath)
    const pathStat = fs.lstatSync(hostPath)
    const expectedStat = existingStat ?? pathStat
    const inodeChanged =
      openedStat.dev !== expectedStat.dev ||
      openedStat.ino !== expectedStat.ino ||
      pathStat.dev !== openedStat.dev ||
      pathStat.ino !== openedStat.ino
    if (verifyErr || !openedStat.isFile() || inodeChanged) {
      return err(
        verifyErr ?? new FileError('permission_denied', 'Target changed during write open', rawPath)
      )
    }
    if (existingStat && !append) fs.ftruncateSync(fd, 0)
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    fs.writeFileSync(fd, buf)
    return ok(undefined)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  } finally {
    closeQuietly(fd)
  }
}

export function safeTruncateFile(
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  size: number,
  context: Context
): Result<void, FileError> {
  if (context.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', rawPath))
  if (!Number.isSafeInteger(size) || size < 0) {
    return err(new FileError('invalid', 'File size must be a non-negative safe integer', rawPath))
  }
  const preErr = verifyRealTarget(canonicalWorkspace, hostPath, rawPath)
  if (preErr) return err(preErr)
  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(hostPath)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
  let fd: number
  try {
    fd = fs.openSync(hostPath, fs.constants.O_RDWR | O_NOFOLLOW_FLAG)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  }
  try {
    const openedStat = fs.fstatSync(fd)
    const postErr = verifyRealTarget(canonicalWorkspace, hostPath, rawPath)
    if (
      postErr ||
      !openedStat.isFile() ||
      openedStat.dev !== lstat.dev ||
      openedStat.ino !== lstat.ino
    ) {
      return err(
        postErr ?? new FileError('permission_denied', 'Target changed during truncate', rawPath)
      )
    }
    fs.ftruncateSync(fd, size)
    return ok(undefined)
  } catch (error) {
    return err(mapFsError(error, rawPath))
  } finally {
    closeQuietly(fd)
  }
}

export function assertTreeHasNoShadowedEntries(
  canonicalWorkspace: string,
  dirPath: string,
  rawPath: string
): FileError | null {
  const stack: string[] = [dirPath]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (!cur) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch (error) {
      return mapFsError(error, rawPath)
    }
    for (const entry of entries) {
      const entryPath = path.join(cur, entry.name)
      if (isGondolinShadowedSegment(entry.name)) {
        return new FileError(
          'permission_denied',
          'Refusing operation on directory containing shadowed .git or .env* entries',
          rawPath
        )
      }
      const violation = checkProtectedPath(entryPath, canonicalWorkspace)
      if (violation && (violation.level === 'hard' || violation.level === 'scope')) {
        return new FileError(
          'permission_denied',
          `Refusing operation containing protected path: ${violation.reason}`,
          rawPath
        )
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) stack.push(entryPath)
    }
  }
  return null
}

export async function safeRenameFile(
  inner: ExecutionEnv,
  canonicalWorkspace: string,
  srcHostPath: string,
  dstHostPath: string,
  rawSrc: string,
  context: Context
): Promise<Result<void, FileError>> {
  if (srcHostPath === canonicalWorkspace) {
    return err(new FileError('permission_denied', 'Cannot rename workspace root', rawSrc))
  }
  try {
    assertNoSymlinkComponents(canonicalWorkspace, srcHostPath, 'write')
    assertNoSymlinkComponents(canonicalWorkspace, dstHostPath, 'write')
  } catch (error) {
    return err(
      new FileError(
        'permission_denied',
        error instanceof Error ? error.message : String(error),
        rawSrc
      )
    )
  }
  try {
    if (fs.lstatSync(srcHostPath).isDirectory()) {
      const treeErr = assertTreeHasNoShadowedEntries(canonicalWorkspace, srcHostPath, rawSrc)
      if (treeErr) return err(treeErr)
    }
  } catch (error) {
    return err(mapFsError(error, rawSrc))
  }
  return inner.renameFile(srcHostPath, dstHostPath, context)
}

export async function safeRemove(
  inner: ExecutionEnv,
  canonicalWorkspace: string,
  hostPath: string,
  rawPath: string,
  opts: { recursive?: boolean; force?: boolean } | undefined,
  context: Context
): Promise<Result<void, FileError>> {
  if (hostPath === canonicalWorkspace) {
    return err(new FileError('permission_denied', 'Cannot remove Gondolin workspace root', rawPath))
  }
  try {
    assertNoSymlinkComponents(canonicalWorkspace, hostPath, 'write')
  } catch (error) {
    return err(
      new FileError(
        'permission_denied',
        error instanceof Error ? error.message : String(error),
        rawPath
      )
    )
  }
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(hostPath)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' && opts?.force) return ok(undefined)
    return err(mapFsError(error, rawPath))
  }
  if (opts?.recursive && stat.isDirectory()) {
    const treeErr = assertTreeHasNoShadowedEntries(canonicalWorkspace, hostPath, rawPath)
    if (treeErr) return err(treeErr)
  }
  return inner.remove(hostPath, opts, context)
}
