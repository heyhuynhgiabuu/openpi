import fs from 'node:fs'
import path from 'node:path'
import type { SandboxStatus } from '../../src/lib/permissionTypes'
import {
  collapseCoveredDirs,
  isCoveredByAnyDir,
  resolveMaskableTarget,
  scanWorkspaceLinuxSecrets,
  sortShallowest,
} from './linuxSandboxScan'
import { canonicalizeLocalPath, getHardProtectedRoots, isUnder } from './protectedPathsNorm'
import {
  HOME_SECRET_LITERALS,
  HOME_SECRET_SUBPATHS,
  isUnsafeWorkspaceRoot,
  resolveWorkspaceGitMetadata,
  SSH_PRIVATE_KEY_NAMES,
  uniqueHomes,
} from './sandboxPaths'
export {
  probeLinuxSandbox,
  resetLinuxSandboxProbeForTests,
  warmLinuxSandbox,
  type ProbeLinuxSandboxOptions,
} from './linuxSandboxProbe'
export type { SandboxStatus }

/** Trusted system locations only — never resolve `bwrap` from user/workspace `PATH`. */
export const LINUX_BWRAP_PATHS = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'] as const

const CONTAINER_SOCKET_PATHS = [
  '/run/docker.sock',
  '/run/podman/podman.sock',
  '/run/containerd/containerd.sock',
] as const

const SYSTEM_SECRET_FILES = ['/etc/shadow', '/etc/gshadow', '/etc/sudoers'] as const
const SYSTEM_SECRET_DIRS = ['/etc/sudoers.d'] as const

export interface LinuxBwrapArgsOptions {
  workspacePath: string
  sandboxTmpDir: string
  cwd?: string
  homeDir?: string
  uid?: number | null
  xdgRuntimeDir?: string | null
  hardProtectedRoots?: readonly string[]
  gitDirs?: readonly string[]
  dotGitFile?: string | null
  extraWritableDirs?: readonly string[]
  /** When true (Orchestrator plan phase), mount workspace read-only while keeping temp writable. */
  readOnlyWorkspace?: boolean
  scanMaxDepth?: number
  scanMaxEntries?: number
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveLinuxBwrapPath(overridePath?: string): string | null {
  if (overridePath !== undefined) {
    return overridePath.trim() && isExecutableFile(overridePath) ? overridePath : null
  }
  for (const candidate of LINUX_BWRAP_PATHS) {
    if (isExecutableFile(candidate)) return candidate
  }
  return null
}

export function resolveLinuxShell(): string {
  for (const shell of ['/bin/bash', '/usr/bin/bash', '/bin/sh']) {
    if (isExecutableFile(shell)) return shell
  }
  return '/bin/sh'
}

function hasDistinctVarTmp(): boolean {
  try {
    const lstat = fs.lstatSync('/var/tmp')
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) return false
    return fs.realpathSync('/var/tmp') !== fs.realpathSync('/tmp')
  } catch {
    return false
  }
}

function collectRuntimeSocketDirs(
  uid: number | null,
  xdgRuntimeDir: string | null,
  protectedAnchors: readonly string[]
): string[] {
  const candidates: string[] = []
  if (uid !== null && Number.isInteger(uid) && uid >= 0) {
    candidates.push(`/run/user/${uid}`)
  }
  if (xdgRuntimeDir?.trim()) candidates.push(xdgRuntimeDir.trim())

  const dirs: string[] = []
  for (const raw of candidates) {
    const target = resolveMaskableTarget(raw)
    if (target?.kind !== 'dir') continue
    if (target.canonical === '/tmp' || target.canonical === '/var/tmp') continue
    if (
      protectedAnchors.some(
        (anchor) => anchor === target.canonical || isUnder(anchor, target.canonical)
      )
    ) {
      continue
    }
    dirs.push(target.canonical)
  }
  return collapseCoveredDirs(dirs)
}

/**
 * Build deterministic `bwrap` mount/namespace arguments using strict 4-phase ordering
 * (shallowest-first within every phase) so `.git`, secret, hard-root, and runtime socket
 * masks always win over workspace binds.
 */
export function buildLinuxBwrapArgs(options: LinuxBwrapArgsOptions): string[] {
  if (!options.workspacePath.trim()) {
    throw new Error('Refusing to build Linux bwrap sandbox for empty or root workspace')
  }
  const canonicalWs = canonicalizeLocalPath(options.workspacePath)
  if (isUnsafeWorkspaceRoot(canonicalWs)) {
    throw new Error('Refusing to build Linux bwrap sandbox for empty or root workspace')
  }
  if (!options.sandboxTmpDir.trim()) {
    throw new Error('Refusing to build Linux bwrap sandbox for unsafe temp directory')
  }
  const canonicalTmp = canonicalizeLocalPath(options.sandboxTmpDir)
  if (isUnsafeWorkspaceRoot(canonicalTmp)) {
    throw new Error('Refusing to build Linux bwrap sandbox for unsafe temp directory')
  }

  // Phase 1: Base read-only root + virtual filesystems + namespace isolation.
  // Keep /run read-only (not tmpfs) so /etc/resolv.conf -> /run/systemd/resolve/* keeps DNS working.
  const args: string[] = [
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
  ]
  const varTmpDistinct = hasDistinctVarTmp()
  if (varTmpDistinct) args.push('--tmpfs', '/var/tmp')
  args.push(
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL'
  )

  // Phase 2: Workspace & temp binds (after --tmpfs /tmp; shallowest-first so parents never shadow children).
  if (
    options.readOnlyWorkspace &&
    (canonicalTmp === canonicalWs || isUnder(canonicalWs, canonicalTmp))
  ) {
    throw new Error('Refusing writable temp directory shadowing read-only workspace')
  }
  const phase2Mounts = new Map<string, '--bind' | '--ro-bind'>()
  phase2Mounts.set(canonicalWs, options.readOnlyWorkspace ? '--ro-bind' : '--bind')
  if (canonicalTmp !== canonicalWs) phase2Mounts.set(canonicalTmp, '--bind')
  for (const extra of options.extraWritableDirs ?? []) {
    const target = resolveMaskableTarget(extra)
    if (target?.kind !== 'dir') continue
    if (
      options.readOnlyWorkspace &&
      (target.canonical === canonicalWs || isUnder(canonicalWs, target.canonical))
    ) {
      continue
    }
    if (!phase2Mounts.has(target.canonical)) phase2Mounts.set(target.canonical, '--bind')
  }
  for (const dir of sortShallowest(phase2Mounts.keys())) {
    args.push(phase2Mounts.get(dir) ?? '--bind', dir, dir)
  }

  // Phase 3: Read-only .git metadata (sorted shortest-first so commondir precedes worktree gitdir).
  const scan = scanWorkspaceLinuxSecrets(canonicalWs, {
    maxDepth: options.scanMaxDepth,
    maxEntries: options.scanMaxEntries,
  })
  const gitMeta =
    options.gitDirs !== undefined
      ? { gitDirs: [...options.gitDirs], dotGitFile: options.dotGitFile ?? null }
      : resolveWorkspaceGitMetadata(canonicalWs)

  const gitDirCandidates: string[] = []
  for (const rawDir of [...gitMeta.gitDirs, ...scan.nestedGitDirs]) {
    const target = resolveMaskableTarget(rawDir)
    if (target?.kind === 'dir') gitDirCandidates.push(target.canonical)
  }
  const roGitDirs = collapseCoveredDirs(gitDirCandidates)
  for (const dir of roGitDirs) args.push('--ro-bind', dir, dir)

  const gitFileCandidates: string[] = []
  for (const rawFile of [
    ...(gitMeta.dotGitFile ? [gitMeta.dotGitFile] : []),
    ...scan.nestedGitFiles,
  ]) {
    const target = resolveMaskableTarget(rawFile)
    if (target?.kind === 'file' && !isCoveredByAnyDir(target.canonical, roGitDirs)) {
      gitFileCandidates.push(target.canonical)
    }
  }
  for (const file of sortShallowest(gitFileCandidates)) args.push('--ro-bind', file, file)

  // Phase 4: Secret, hard-root & runtime AF_UNIX socket masking (LAST so masks always win over workspace binds).
  const uid =
    options.uid !== undefined
      ? options.uid
      : typeof process.getuid === 'function'
        ? process.getuid()
        : null
  const xdgRuntimeDir =
    options.xdgRuntimeDir !== undefined
      ? options.xdgRuntimeDir
      : (process.env.XDG_RUNTIME_DIR ?? null)
  const runtimeDirs = collectRuntimeSocketDirs(uid, xdgRuntimeDir, [canonicalWs, canonicalTmp])
  const rawMaskDirs: string[] = [...runtimeDirs, ...scan.secretDirs]
  const rawMaskFiles: string[] = [...scan.secretFiles]
  for (const sock of CONTAINER_SOCKET_PATHS) {
    const target = resolveMaskableTarget(sock)
    if (target?.kind === 'file') rawMaskFiles.push(target.canonical)
  }
  for (const root of options.hardProtectedRoots ?? getHardProtectedRoots()) {
    const target = resolveMaskableTarget(root)
    if (target?.kind === 'dir') rawMaskDirs.push(target.canonical)
    else if (target?.kind === 'file') rawMaskFiles.push(target.canonical)
  }
  for (const home of uniqueHomes(options.homeDir)) {
    for (const rel of HOME_SECRET_SUBPATHS) {
      const target = resolveMaskableTarget(path.join(home, rel))
      if (target?.kind === 'dir') rawMaskDirs.push(target.canonical)
      else if (target?.kind === 'file') rawMaskFiles.push(target.canonical)
    }
    for (const rel of [...HOME_SECRET_LITERALS, ...SSH_PRIVATE_KEY_NAMES]) {
      const target = resolveMaskableTarget(path.join(home, rel))
      if (target?.kind === 'file') rawMaskFiles.push(target.canonical)
      else if (target?.kind === 'dir') rawMaskDirs.push(target.canonical)
    }
  }
  for (const dir of SYSTEM_SECRET_DIRS) {
    const target = resolveMaskableTarget(dir)
    if (target?.kind === 'dir') rawMaskDirs.push(target.canonical)
  }
  for (const file of SYSTEM_SECRET_FILES) {
    const target = resolveMaskableTarget(file)
    if (target?.kind === 'file') rawMaskFiles.push(target.canonical)
  }

  const maskedDirs = collapseCoveredDirs(rawMaskDirs)
  for (const dir of maskedDirs) args.push('--tmpfs', dir)

  const maskedFiles = sortShallowest(rawMaskFiles).filter(
    (file) => !isCoveredByAnyDir(file, maskedDirs)
  )
  for (const file of maskedFiles) args.push('--ro-bind', '/dev/null', file)

  // Effective working directory inside the sandbox.
  const rawCwd = options.cwd?.trim() ? canonicalizeLocalPath(options.cwd) : canonicalWs
  const tmpRoots = varTmpDistinct ? ['/tmp', '/var/tmp'] : ['/tmp']
  const cwdInEphemeralTmp = tmpRoots.some((root) => rawCwd === root || isUnder(rawCwd, root))
  const effectiveCwd =
    cwdInEphemeralTmp &&
    rawCwd !== canonicalWs &&
    !isUnder(rawCwd, canonicalWs) &&
    rawCwd !== canonicalTmp &&
    !isUnder(rawCwd, canonicalTmp)
      ? canonicalWs
      : rawCwd
  args.push('--chdir', effectiveCwd)

  return args
}
