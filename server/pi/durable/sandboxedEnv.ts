import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import {
  ExecutionError,
  type ExecutionEnv,
  type ShellExecOptions,
  type ShellExecResult,
} from '@earendil-works/pi-durable/env'
import { readSandboxFailClosed } from '../../../daemon/envVars'
import type { EgressProxyEndpoint, EgressProxyHandle } from '../../services/egressProxy'
import {
  buildLinuxBwrapArgs,
  probeLinuxSandbox,
  resolveLinuxBwrapPath,
  resolveLinuxShell,
} from '../../services/linuxSandbox'
import {
  buildMacosSeatbeltProfile,
  ensureSandboxTmpDir,
  isUnsafeWorkspaceRoot,
  MACOS_SANDBOX_EXEC_PATH,
  probeMacosSandbox,
  type ProbeMacosSandboxOptions,
  type SandboxStatus,
} from '../../services/macosSandbox'
import { buildEgressProxyChildEnv } from '../../services/macosSandboxNetwork'
import { canonicalizeLocalPath } from '../../services/protectedPathsNorm'

export interface SandboxedExecutionEnvOptions {
  workspacePath?: string
  platform?: NodeJS.Platform
  sandboxExecPath?: string
  bwrapPath?: string
  probe?: (options?: ProbeMacosSandboxOptions) => SandboxStatus
  homeDir?: string
  baseTmpDir?: string
  readOnlyWorkspace?: boolean
  strictHomeReads?: boolean
  extraReadOnlyDirs?: readonly string[]
  egressProxy?: EgressProxyHandle
  /** Fail closed on Linux when `bwrap` probe is inactive (defaults to `COCA_SANDBOX_FAIL_CLOSED`). */
  failClosed?: boolean
}

function buildBaseSandboxEnv(
  sandboxTmpDir: string,
  callerEnv: Record<string, string> | undefined
): Record<string, string> {
  const cacheRoot = path.join(sandboxTmpDir, 'cache')
  return {
    ...callerEnv,
    npm_config_cache: path.join(cacheRoot, 'npm'),
    GOCACHE: path.join(cacheRoot, 'go-build'),
    PIP_CACHE_DIR: path.join(cacheRoot, 'pip'),
    UV_CACHE_DIR: path.join(cacheRoot, 'uv'),
    XDG_CACHE_HOME: path.join(cacheRoot, 'xdg'),
    TMPDIR: sandboxTmpDir,
  }
}

/**
 * Wrap an `ExecutionEnv` so `exec()` runs inside macOS Seatbelt (`sandbox-exec`) or Linux
 * `bubblewrap` (`bwrap`) via `argv` (never shell string-wrapping), while delegating all
 * `FileSystem` methods directly without `Proxy` (which would break JS private fields such
 * as `LocalExecutionEnv.#connection`).
 */
export function createSandboxedExecutionEnv(
  inner: ExecutionEnv,
  options: SandboxedExecutionEnvOptions
): ExecutionEnv {
  const platform = options.platform ?? process.platform
  const sandboxBin = options.sandboxExecPath ?? MACOS_SANDBOX_EXEC_PATH

  async function execDarwin(
    command: string | readonly string[],
    execOptions: ShellExecOptions | undefined,
    context: Context
  ): Promise<{ ok: true; value: ShellExecResult } | { ok: false; error: ExecutionError }> {
    const runProbe = options.probe ?? probeMacosSandbox
    const networkEnabled = Boolean(options.egressProxy?.isEnabled())
    const status = runProbe({ networkEgress: networkEnabled })
    if (!status.active) {
      return {
        ok: false,
        error: new ExecutionError(
          'spawn_error',
          `macOS sandbox unavailable: ${status.reason ?? 'startup probe failed'}`
        ),
      }
    }

    const rawWs = (options.workspacePath || inner.cwd).trim()
    const canonicalWs = rawWs ? canonicalizeLocalPath(rawWs) : ''
    if (isUnsafeWorkspaceRoot(canonicalWs)) {
      return {
        ok: false,
        error: new ExecutionError(
          'spawn_error',
          'Refusing to run sandboxed command without a valid workspace directory'
        ),
      }
    }

    let proxyEndpoint: EgressProxyEndpoint | null = null
    if (networkEnabled && options.egressProxy) {
      try {
        proxyEndpoint = await options.egressProxy.ensureEndpoint()
        if (!options.egressProxy.isEnabled()) proxyEndpoint = null
      } catch (error) {
        return {
          ok: false,
          error: new ExecutionError(
            'spawn_error',
            `Failed to start local egress proxy: ${error instanceof Error ? error.message : String(error)}`
          ),
        }
      }
    }

    let sandboxTmpDir: string
    let profile: string
    try {
      sandboxTmpDir = ensureSandboxTmpDir(canonicalWs, options.baseTmpDir)
      profile = buildMacosSeatbeltProfile({
        workspacePath: canonicalWs,
        sandboxTmpDir,
        homeDir: options.homeDir,
        readOnlyWorkspace: options.readOnlyWorkspace,
        extraReadOnlyDirs: options.extraReadOnlyDirs,
        networkProxyPort: proxyEndpoint?.port,
        strictHomeReads: options.strictHomeReads,
      })
    } catch (error) {
      return {
        ok: false,
        error: new ExecutionError(
          'spawn_error',
          `Failed to prepare macOS sandbox profile: ${error instanceof Error ? error.message : String(error)}`
        ),
      }
    }

    const mergedEnv = buildBaseSandboxEnv(sandboxTmpDir, execOptions?.env)
    if (proxyEndpoint) {
      Object.assign(mergedEnv, buildEgressProxyChildEnv(proxyEndpoint.port, proxyEndpoint.token))
    }

    const argv: readonly string[] =
      typeof command === 'string'
        ? [sandboxBin, '-p', profile, '--', '/bin/bash', '-c', command]
        : [sandboxBin, '-p', profile, '--', ...command]

    return inner.exec(argv, { ...execOptions, env: mergedEnv }, context)
  }

  async function execLinux(
    command: string | readonly string[],
    execOptions: ShellExecOptions | undefined,
    context: Context
  ): Promise<{ ok: true; value: ShellExecResult } | { ok: false; error: ExecutionError }> {
    const status = options.probe
      ? options.probe()
      : probeLinuxSandbox({ platform: options.platform, bwrapPath: options.bwrapPath })
    if (!status.active) {
      const failClosed = options.failClosed ?? readSandboxFailClosed(process.env)
      if (failClosed) {
        return {
          ok: false,
          error: new ExecutionError(
            'spawn_error',
            `Linux bwrap sandbox unavailable: ${status.reason ?? 'startup probe failed'}`
          ),
        }
      }
      // Honest degradation when bwrap is not installed or userns is blocked by AppArmor/kernel.
      return inner.exec(command, execOptions, context)
    }

    const bwrapBin = resolveLinuxBwrapPath(options.bwrapPath)
    if (!bwrapBin) {
      return {
        ok: false,
        error: new ExecutionError(
          'spawn_error',
          'Linux bwrap sandbox binary disappeared after startup probe'
        ),
      }
    }

    const rawWs = (options.workspacePath || inner.cwd).trim()
    const canonicalWs = rawWs ? canonicalizeLocalPath(rawWs) : ''
    if (isUnsafeWorkspaceRoot(canonicalWs)) {
      return {
        ok: false,
        error: new ExecutionError(
          'spawn_error',
          'Refusing to run sandboxed command without a valid workspace directory'
        ),
      }
    }

    let sandboxTmpDir: string
    let bwrapArgs: string[]
    try {
      sandboxTmpDir = ensureSandboxTmpDir(canonicalWs, options.baseTmpDir)
      const resolvedCwd = execOptions?.cwd
        ? path.resolve(inner.cwd || canonicalWs, execOptions.cwd)
        : inner.cwd || canonicalWs
      bwrapArgs = buildLinuxBwrapArgs({
        workspacePath: canonicalWs,
        sandboxTmpDir,
        cwd: resolvedCwd,
        homeDir: options.homeDir,
        readOnlyWorkspace: options.readOnlyWorkspace,
        extraReadOnlyDirs: options.extraReadOnlyDirs,
      })
    } catch (error) {
      return {
        ok: false,
        error: new ExecutionError(
          'spawn_error',
          `Failed to prepare Linux bwrap sandbox: ${error instanceof Error ? error.message : String(error)}`
        ),
      }
    }

    const mergedEnv = buildBaseSandboxEnv(sandboxTmpDir, execOptions?.env)
    const childCmd: readonly string[] =
      typeof command === 'string' ? [resolveLinuxShell(), '-c', command] : command
    const argv: readonly string[] = [bwrapBin, ...bwrapArgs, '--', ...childCmd]

    return inner.exec(argv, { ...execOptions, env: mergedEnv }, context)
  }

  const env: ExecutionEnv = {
    get id() {
      return inner.id
    },
    get cwd() {
      return inner.cwd
    },
    set cwd(value: string) {
      inner.cwd = value
    },
    absolutePath: (p, ctx) => inner.absolutePath(p, ctx),
    joinPath: (parts, ctx) => inner.joinPath(parts, ctx),
    readTextFile: (p, ctx) => inner.readTextFile(p, ctx),
    openTextLineReader: (p, ctx) => inner.openTextLineReader(p, ctx),
    readTextLines: (p, opts, ctx) => inner.readTextLines(p, opts, ctx),
    readBinaryFile: (p, ctx) => inner.readBinaryFile(p, ctx),
    openBinaryReader: (p, opts, ctx) => inner.openBinaryReader(p, opts, ctx),
    writeFile: (p, content, ctx) => inner.writeFile(p, content, ctx),
    appendFile: (p, content, ctx) => inner.appendFile(p, content, ctx),
    truncateFile: (p, size, ctx) => inner.truncateFile(p, size, ctx),
    flushFile: (p, ctx) => inner.flushFile(p, ctx),
    flushDir: (p, ctx) => inner.flushDir(p, ctx),
    renameFile: (src, dst, ctx) => inner.renameFile(src, dst, ctx),
    fileInfo: (p, ctx) => inner.fileInfo(p, ctx),
    listDir: (p, ctx) => inner.listDir(p, ctx),
    openDirReader: (p, ctx) => inner.openDirReader(p, ctx),
    watch: (targets, onChange, ctx) => inner.watch(targets, onChange, ctx),
    canonicalPath: (p, ctx) => inner.canonicalPath(p, ctx),
    exists: (p, ctx) => inner.exists(p, ctx),
    createDir: (p, opts, ctx) => inner.createDir(p, opts, ctx),
    remove: (p, opts, ctx) => inner.remove(p, opts, ctx),
    createTempDir: (prefix, ctx) => inner.createTempDir(prefix, ctx),
    createTempFile: (opts, ctx) => inner.createTempFile(opts, ctx),
    cleanup: (ctx) => inner.cleanup(ctx),
    exec(command, execOptions, context) {
      if (platform === 'darwin') return execDarwin(command, execOptions, context)
      if (platform === 'linux') return execLinux(command, execOptions, context)
      return inner.exec(command, execOptions, context)
    },
  }

  if (inner.listFiles) {
    const innerListFiles = inner.listFiles.bind(inner)
    env.listFiles = (p, opts, ctx) => innerListFiles(p, opts, ctx)
  }
  if (inner.openFileSearch) {
    const innerOpenFileSearch = inner.openFileSearch.bind(inner)
    env.openFileSearch = (p, opts, ctx) => innerOpenFileSearch(p, opts, ctx)
  }

  return env
}
