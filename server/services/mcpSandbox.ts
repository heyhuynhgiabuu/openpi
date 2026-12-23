import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readSandboxFailClosed } from '../../daemon/envVars'
import { scrubLocalBashEnv } from './envScrub'
import { buildLinuxBwrapArgs, probeLinuxSandbox, resolveLinuxBwrapPath } from './linuxSandbox'
import {
  buildMacosSeatbeltProfile,
  ensureSandboxTmpDir,
  isUnsafeWorkspaceRoot,
  MACOS_SANDBOX_EXEC_PATH,
  probeMacosSandbox,
  type ProbeMacosSandboxOptions,
  type SandboxStatus,
} from './macosSandbox'
import { canonicalizeLocalPath, isUnder } from './protectedPathsNorm'

export interface WrapStdioMcpInput {
  readonly name: string
  readonly command: string
  readonly args: readonly string[]
  readonly cwd?: string
  readonly processEnv: NodeJS.ProcessEnv
  readonly serverEnv: Readonly<Record<string, string>>
  readonly sandboxEnabled: boolean
  readonly failClosed?: boolean
  readonly platform?: NodeJS.Platform
  readonly sandboxExecPath?: string
  readonly bwrapPath?: string
  readonly probe?: (options?: ProbeMacosSandboxOptions) => SandboxStatus
  readonly homeDir?: string
  readonly baseTmpDir?: string
}

export interface WrappedStdioMcpCommand {
  readonly command: string
  readonly args: string[]
  readonly env: Record<string, string>
  readonly sandboxed: boolean
}

function buildMcpSandboxEnv(
  sandboxTmpDir: string,
  processEnv: NodeJS.ProcessEnv,
  serverEnv: Readonly<Record<string, string>>
): Record<string, string> {
  const cacheRoot = path.join(sandboxTmpDir, 'cache')
  return {
    ...scrubLocalBashEnv(processEnv),
    npm_config_cache: path.join(cacheRoot, 'npm'),
    GOCACHE: path.join(cacheRoot, 'go-build'),
    PIP_CACHE_DIR: path.join(cacheRoot, 'pip'),
    UV_CACHE_DIR: path.join(cacheRoot, 'uv'),
    XDG_CACHE_HOME: path.join(cacheRoot, 'xdg'),
    ...serverEnv,
    TMPDIR: sandboxTmpDir,
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

function assertSafeOwnedDir(dir: string, realRoot: string): string {
  const st = fs.lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Refusing unsafe MCP sandbox directory "${dir}" (symlink or non-directory)`)
  }
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null
  if (currentUid !== null && st.uid !== currentUid) {
    throw new Error(`Refusing MCP sandbox directory "${dir}" owned by another user`)
  }
  const canonical = canonicalizeLocalPath(dir)
  if (!isUnder(canonical, realRoot) || isUnsafeWorkspaceRoot(canonical)) {
    throw new Error(`Refusing MCP sandbox directory "${dir}" outside temp root`)
  }
  return canonical
}

function resolveMcpWorkspaceDir(
  name: string,
  cwd: string | undefined,
  baseTmpDir: string | undefined
): string {
  const trimmed = cwd?.trim()
  if (trimmed) {
    const canonical = canonicalizeLocalPath(trimmed)
    if (!isUnsafeWorkspaceRoot(canonical)) return canonical
  }
  const tag = createHash('sha256').update(name).digest('hex').slice(0, 12)
  const rawRoot = path.resolve(baseTmpDir ?? os.tmpdir())
  const realRoot = canonicalizeLocalPath(rawRoot)
  if (isUnsafeWorkspaceRoot(realRoot)) {
    throw new Error('Refusing to create MCP sandbox directory under unsafe root')
  }
  const dir = path.join(realRoot, `coca-mcp-${tag}`)
  try {
    return assertSafeOwnedDir(dir, realRoot)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  fs.mkdirSync(dir, { mode: 0o700 })
  return assertSafeOwnedDir(dir, realRoot)
}

/**
 * Wraps a POSIX stdio MCP command inside macOS Seatbelt or Linux `bwrap` (no network proxy by
 * default). Global MCP servers without a `cwd` receive an isolated non-root temp dir plus cache
 * env vars so `npx`/`uvx` servers can write caches without weakening root boundaries.
 */
export function wrapStdioMcpCommand(input: WrapStdioMcpInput): WrappedStdioMcpCommand {
  const platform = input.platform ?? process.platform
  const scrubbedEnv: Record<string, string> = {
    ...scrubLocalBashEnv(input.processEnv),
    ...input.serverEnv,
  }
  if (!input.sandboxEnabled || (platform !== 'darwin' && platform !== 'linux')) {
    return {
      command: input.command,
      args: [...input.args],
      env: scrubbedEnv,
      sandboxed: false,
    }
  }

  if (platform === 'darwin') {
    const status = (input.probe ?? probeMacosSandbox)({ networkEgress: false })
    if (!status.active) {
      throw new Error(
        `MCP stdio sandbox unavailable for "${input.name}": ${status.reason ?? 'startup probe failed'}`
      )
    }
    const workspaceDir = resolveMcpWorkspaceDir(input.name, input.cwd, input.baseTmpDir)
    const sandboxTmpDir = ensureSandboxTmpDir(workspaceDir, input.baseTmpDir)
    const profile = buildMacosSeatbeltProfile({
      workspacePath: workspaceDir,
      sandboxTmpDir,
      homeDir: input.homeDir,
    })
    return {
      command: input.sandboxExecPath ?? MACOS_SANDBOX_EXEC_PATH,
      args: ['-p', profile, '--', input.command, ...input.args],
      env: buildMcpSandboxEnv(sandboxTmpDir, input.processEnv, input.serverEnv),
      sandboxed: true,
    }
  }

  const status = input.probe
    ? input.probe()
    : probeLinuxSandbox({ platform, bwrapPath: input.bwrapPath })
  if (!status.active) {
    const failClosed = input.failClosed ?? readSandboxFailClosed(input.processEnv)
    if (failClosed) {
      throw new Error(
        `MCP stdio Linux bwrap sandbox unavailable for "${input.name}": ${status.reason ?? 'startup probe failed'}`
      )
    }
    return {
      command: input.command,
      args: [...input.args],
      env: scrubbedEnv,
      sandboxed: false,
    }
  }

  const bwrapBin = resolveLinuxBwrapPath(input.bwrapPath)
  if (!bwrapBin) {
    throw new Error(`Linux bwrap sandbox binary disappeared for MCP server "${input.name}"`)
  }
  const workspaceDir = resolveMcpWorkspaceDir(input.name, input.cwd, input.baseTmpDir)
  const sandboxTmpDir = ensureSandboxTmpDir(workspaceDir, input.baseTmpDir)
  const bwrapArgs = buildLinuxBwrapArgs({
    workspacePath: workspaceDir,
    sandboxTmpDir,
    cwd: workspaceDir,
    homeDir: input.homeDir,
  })
  return {
    command: bwrapBin,
    args: [...bwrapArgs, '--', input.command, ...input.args],
    env: buildMcpSandboxEnv(sandboxTmpDir, input.processEnv, input.serverEnv),
    sandboxed: true,
  }
}
