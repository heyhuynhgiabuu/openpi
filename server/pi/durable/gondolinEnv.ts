import path from 'node:path'
import {
  err,
  FileError,
  ok,
  type DirReader,
  type ExecutionEnv,
  type FileInfo,
  type Result,
} from '@earendil-works/pi-durable/env'
import { canonicalizeLocalPath, checkProtectedPath } from '../../services/protectedPaths'
import { isUnsafeWorkspaceRoot } from '../../services/macosSandbox'
import { execInGondolinVm } from './gondolinExec'
import {
  GUEST_WORKSPACE,
  isGondolinShadowedSegment,
  isGondolinShadowedVfsPath,
  mapGondolinGuestPathToHost,
  rejectUnsafeSymlinkPrefix,
} from './gondolinPolicy'

export interface GondolinExecOutputChunk {
  readonly stream: 'stdout' | 'stderr'
  readonly data: Buffer | Uint8Array | string
}

export interface GondolinVmExecProcess extends PromiseLike<{ exitCode: number }> {
  output(): AsyncIterable<GondolinExecOutputChunk>
}

export interface GondolinVmLike {
  readonly backend: 'gondolin-krun' | 'gondolin-qemu'
  exec(
    command: string | string[],
    options: {
      cwd: string
      env?: Record<string, string>
      signal?: AbortSignal
      stdout: 'pipe'
      stderr: 'pipe'
    }
  ): GondolinVmExecProcess
  close(): Promise<void>
}

export interface GondolinExecutionEnvOptions {
  readonly conversationId: number
  readonly workspacePath: string
  readonly getVm: () => Promise<GondolinVmLike>
  readonly isReadOnlyWorkspace: () => boolean
}

export interface JailedPathResult {
  readonly hostPath: string
  readonly guestPath: string
}

function toGuestRel(canonicalWorkspace: string, hostPath: string): string | null {
  const canonicalTarget = canonicalizeLocalPath(hostPath)
  const rel = path.relative(canonicalWorkspace, canonicalTarget)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  if (!rel) return GUEST_WORKSPACE
  return path.posix.join(GUEST_WORKSPACE, rel.split(path.sep).join(path.posix.sep))
}

export function resolveJailedWorkspacePath(
  rawPath: string,
  currentCwd: string,
  canonicalWorkspace: string
): Result<JailedPathResult, FileError> {
  if (!rawPath || rawPath.includes('\0')) {
    return err(new FileError('invalid', 'Invalid path inside Gondolin workspace', rawPath))
  }
  const mapped = mapGondolinGuestPathToHost(rawPath, canonicalWorkspace)
  const hostPath = path.isAbsolute(mapped) ? path.resolve(mapped) : path.resolve(currentCwd, mapped)
  const canonicalHostPath = canonicalizeLocalPath(hostPath)
  const symlinkError = rejectUnsafeSymlinkPrefix(canonicalWorkspace, canonicalHostPath, rawPath)
  if (symlinkError) return err(symlinkError)
  const violation = checkProtectedPath(canonicalHostPath, canonicalWorkspace)
  if (violation && (violation.level === 'hard' || violation.level === 'scope')) {
    return err(
      new FileError('permission_denied', `Gondolin workspace jail: ${violation.reason}`, rawPath)
    )
  }
  const guestPath = toGuestRel(canonicalWorkspace, canonicalHostPath)
  if (!guestPath) {
    return err(
      new FileError('permission_denied', 'Path escapes Gondolin mounted workspace', rawPath)
    )
  }
  if (isGondolinShadowedVfsPath(guestPath)) {
    return err(
      new FileError(
        'permission_denied',
        'Gondolin workspace jail: shadowed path is blocked',
        rawPath
      )
    )
  }
  return ok({ hostPath: canonicalHostPath, guestPath })
}

function filterVisibleEntries(entries: readonly FileInfo[]): FileInfo[] {
  return entries.filter((entry) => !isGondolinShadowedSegment(entry.name))
}

function wrapDirReader(inner: DirReader): DirReader {
  return {
    async next(maxEntries, context) {
      const res = await inner.next(maxEntries, context)
      if (!res.ok) return res
      return ok({ entries: filterVisibleEntries(res.value.entries), done: res.value.done })
    },
    close: (context) => inner.close(context),
  }
}

export function createGondolinExecutionEnv(
  inner: ExecutionEnv,
  options: GondolinExecutionEnvOptions
): ExecutionEnv {
  const canonicalWorkspace = canonicalizeLocalPath(options.workspacePath)
  if (isUnsafeWorkspaceRoot(canonicalWorkspace)) {
    throw new Error('Refusing to create Gondolin execution env for unsafe workspace root')
  }
  let currentCwd = canonicalWorkspace

  const jailRead = (p: string) => resolveJailedWorkspacePath(p, currentCwd, canonicalWorkspace)
  const jailWrite = (p: string): Result<JailedPathResult, FileError> => {
    if (options.isReadOnlyWorkspace()) {
      return err(
        new FileError('permission_denied', 'Gondolin workspace is read-only during plan phase', p)
      )
    }
    return jailRead(p)
  }

  return {
    get id() {
      return `gondolin:${options.conversationId}`
    },
    get cwd() {
      return currentCwd
    },
    set cwd(value: string) {
      const resolved = jailRead(value)
      if (!resolved.ok) throw resolved.error
      currentCwd = resolved.value.hostPath
    },
    absolutePath: async (p) => {
      const r = jailRead(p)
      return r.ok ? ok(r.value.hostPath) : r
    },
    joinPath: async (parts) => {
      const r = jailRead(path.join(...parts))
      return r.ok ? ok(r.value.hostPath) : r
    },
    readTextFile: async (p, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.readTextFile(r.value.hostPath, ctx) : r
    },
    openTextLineReader: async (p, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.openTextLineReader(r.value.hostPath, ctx) : r
    },
    readTextLines: async (p, opts, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.readTextLines(r.value.hostPath, opts, ctx) : r
    },
    readBinaryFile: async (p, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.readBinaryFile(r.value.hostPath, ctx) : r
    },
    openBinaryReader: async (p, opts, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.openBinaryReader(r.value.hostPath, opts, ctx) : r
    },
    writeFile: async (p, content, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.writeFile(r.value.hostPath, content, ctx) : r
    },
    appendFile: async (p, content, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.appendFile(r.value.hostPath, content, ctx) : r
    },
    truncateFile: async (p, size, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.truncateFile(r.value.hostPath, size, ctx) : r
    },
    flushFile: async (p, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.flushFile(r.value.hostPath, ctx) : r
    },
    flushDir: async (p, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.flushDir(r.value.hostPath, ctx) : r
    },
    renameFile: async (src, dst, ctx) => {
      const rSrc = jailWrite(src)
      if (!rSrc.ok) return rSrc
      const rDst = jailWrite(dst)
      return rDst.ok ? inner.renameFile(rSrc.value.hostPath, rDst.value.hostPath, ctx) : rDst
    },
    fileInfo: async (p, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.fileInfo(r.value.hostPath, ctx) : r
    },
    listDir: async (p, ctx) => {
      const r = jailRead(p)
      if (!r.ok) return r
      const listed = await inner.listDir(r.value.hostPath, ctx)
      return listed.ok ? ok(filterVisibleEntries(listed.value)) : listed
    },
    openDirReader: async (p, ctx) => {
      const r = jailRead(p)
      if (!r.ok) return r
      const reader = await inner.openDirReader(r.value.hostPath, ctx)
      return reader.ok ? ok(wrapDirReader(reader.value)) : reader
    },
    watch: async (targets, onChange, ctx) => {
      const mapped = []
      for (const target of targets) {
        const r = jailRead(target.path)
        if (!r.ok) return r
        mapped.push({ ...target, path: r.value.hostPath })
      }
      return inner.watch(mapped, onChange, ctx)
    },
    canonicalPath: async (p, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.canonicalPath(r.value.hostPath, ctx) : r
    },
    exists: async (p, ctx) => {
      const r = jailRead(p)
      return r.ok ? inner.exists(r.value.hostPath, ctx) : r
    },
    createDir: async (p, opts, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.createDir(r.value.hostPath, opts, ctx) : r
    },
    remove: async (p, opts, ctx) => {
      const r = jailWrite(p)
      return r.ok ? inner.remove(r.value.hostPath, opts, ctx) : r
    },
    createTempDir: async () =>
      err(
        new FileError('not_supported', 'Host temp directories are disabled in Gondolin micro-VM')
      ),
    createTempFile: async () =>
      err(new FileError('not_supported', 'Host temp files are disabled in Gondolin micro-VM')),
    cleanup: async () => undefined,
    exec: (command, execOptions, context) =>
      execInGondolinVm({
        command,
        execOptions,
        context,
        currentCwd,
        jailRead,
        getVm: options.getVm,
      }),
  }
}
