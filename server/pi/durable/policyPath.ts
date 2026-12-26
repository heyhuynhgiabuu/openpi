import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseWorkspaceLocation } from '../../../src/lib/workspaceLocation'
import { isWindowsRemotePath } from '../../git/remotePath'
import { mapGondolinGuestPathToHost } from './gondolinPolicy'

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g

/** Mirror pi-durable's `normalizeToolPath` so `@`-prefixed or Unicode-spaced paths cannot slip past policy. */
function normalizeToolPath(target: string): string {
  const normalized = target.replace(UNICODE_SPACES, ' ')
  return normalized.startsWith('@') ? normalized.slice(1) : normalized
}

/**
 * Expand a leading `~` before policy checks. `checkProtectedPath` compares absolute paths, so a
 * model-written `~/.ssh/id_rsa` would otherwise slip past the hard rules.
 */
function expandHome(target: string): string {
  if (target === '~') return homedir()
  if (target.startsWith('~/') || target.startsWith('~\\')) {
    return path.join(homedir(), target.slice(2))
  }
  return target
}

function unwrapWorkspaceCwd(workspacePath: string | null | undefined): string | null {
  if (!workspacePath) return null
  const loc = parseWorkspaceLocation(workspacePath)
  return loc.kind === 'remote' ? loc.remoteCwd : loc.path
}

/** Decode `file://` URLs the way NodeExecutionEnv and RemoteExecutionEnv resolve them. */
function decodeFileUrl(
  target: string,
  workspacePath: string | null | undefined,
  isRemote?: boolean
): string {
  if (!/^file:/i.test(target)) return target
  try {
    return fileURLToPath(
      target,
      isRemote
        ? { windows: isWindowsRemotePath(unwrapWorkspaceCwd(workspacePath) ?? '') }
        : undefined
    )
  } catch {
    return target
  }
}

/**
 * Resolve the path the way the tool will: `~` against the real home, `file://` decoded as in the
 * execution env, and relative paths against the tool's working directory.
 */
export function resolveToolPath(
  target: string,
  workspacePath: string | null | undefined,
  isRemote?: boolean,
  isGondolin?: boolean
): string {
  const normalized = decodeFileUrl(normalizeToolPath(target), workspacePath, isRemote)
  if (isRemote) {
    // On SSH remotes, never expand `~` with the local host's `os.homedir()` or host `path.resolve()`.
    const clean = normalized.replace(/\\/g, '/')
    if (clean === '~') return '~'
    if (clean.startsWith('~/')) {
      const rest = path.posix.normalize(clean.slice(2))
      if (rest === '.' || rest === '') return '~'
      if (rest.startsWith('..')) return path.posix.resolve('/', rest)
      return `~/${rest}`
    }
    const base = unwrapWorkspaceCwd(workspacePath) ?? '/'
    if (isWindowsRemotePath(normalized) || isWindowsRemotePath(base)) {
      return path.win32.resolve(base, normalized).replace(/\\/g, '/')
    }
    if (clean.startsWith('/')) return path.posix.resolve('/', clean)
    return path.posix.resolve(base, clean)
  }
  if (isGondolin && workspacePath) {
    const mapped = mapGondolinGuestPathToHost(normalized, workspacePath)
    if (path.isAbsolute(mapped)) return path.resolve(mapped)
    return path.resolve(workspacePath, mapped)
  }
  const expanded = expandHome(normalized)
  if (path.isAbsolute(expanded)) return path.resolve(expanded)
  return path.resolve(workspacePath ?? process.cwd(), expanded)
}

export function checkRemoteProtectedPath(
  target: string,
  workspacePath: string | null | undefined
): { level: 'hard' | 'soft' | 'scope'; rule: string; reason: string } | null {
  const normalized = target.replace(/\\/g, '/')
  const hardPatterns: Array<[RegExp, string, string]> = [
    [/(^|\/)\.ssh(\/|$)/i, 'remote-ssh', 'SSH keys and config are hard-protected'],
    [
      /(^|\/)id_(?:rsa|ed25519|ecdsa|dsa|ed25519_sk|ecdsa_sk)$/i,
      'remote-ssh-key',
      'SSH private key files are hard-protected',
    ],
    [/(^|\/)\.aws(\/|$)/i, 'remote-aws', 'AWS credentials are hard-protected'],
    [/(^|\/)\.kube(\/|$)/i, 'remote-kube', 'Kubernetes credentials are hard-protected'],
    [/(^|\/)\.gnupg(\/|$)/i, 'remote-gnupg', 'GPG keys are hard-protected'],
    [
      /(^|\/)(?:\.(?:bash_history|zsh_history|fish_history|netrc|npmrc|pypirc|git-credentials)|fish_history)$/i,
      'remote-shell-auth',
      'Shell history and auth files are hard-protected',
    ],
    [
      /(^|\/)\.docker\/config\.json$/i,
      'remote-docker-auth',
      'Docker auth config is hard-protected',
    ],
    [/(^|\/)\.git\/objects(\/|$)/i, 'remote-git-objects', 'Git object store is hard-protected'],
    [/(^|\/)\.git(\/|$)/i, 'remote-git-metadata', 'Git metadata (hooks, config) is hard-protected'],
    [/(^|\/)\.pi\/agent\/auth/i, 'remote-pi-auth', 'Pi agent auth credentials are hard-protected'],
    [/^\/etc\/(shadow|passwd|sudoers)/i, 'remote-etc', 'System auth files are hard-protected'],
  ]
  for (const [pattern, rule, reason] of hardPatterns) {
    if (pattern.test(normalized)) return { level: 'hard', rule, reason }
  }
  const baseName = path.posix.basename(normalized).toLowerCase()
  if (
    baseName === '.env' ||
    (baseName.startsWith('.env.') &&
      !['.env.example', '.env.sample', '.env.template', '.env.dist'].includes(baseName))
  ) {
    return { level: 'hard', rule: 'remote-env', reason: 'Environment secret file (.env*)' }
  }
  if (
    /(^|\/)\.pi\/(?:mcp\.json|settings\.json|agents(?:\/|$)|extensions(?:\/|$))/i.test(normalized)
  ) {
    return {
      level: 'soft',
      rule: 'remote-pi-project-config',
      reason:
        'Project .pi executable config (.pi/mcp.json, .pi/agents/, .pi/settings.json) requires explicit user approval',
    }
  }
  if (/(^|\/)\.pi\/(?:agent\/)?memory\.md$/i.test(normalized)) {
    return {
      level: 'soft',
      rule: 'remote-pi-memory',
      reason: 'Curated MEMORY.md requires explicit user approval',
    }
  }
  if (/(^|\/)\.(bashrc|zshrc|profile|bash_profile|zprofile)$/i.test(normalized)) {
    return { level: 'soft', rule: 'remote-shell-rc', reason: 'Shell startup file' }
  }
  if (normalized === '~' || normalized.startsWith('~/')) {
    return {
      level: 'scope',
      rule: 'remote-home-scope',
      reason: 'Path targets remote home directory outside workspace',
    }
  }
  const effectiveWs = unwrapWorkspaceCwd(workspacePath)
  if (effectiveWs) {
    if (isWindowsRemotePath(effectiveWs) || isWindowsRemotePath(normalized)) {
      const cleanWs = path.win32.resolve(effectiveWs).toLowerCase()
      const cleanTarget = path.win32.resolve(normalized.replace(/\//g, '\\')).toLowerCase()
      const rel = path.win32.relative(cleanWs, cleanTarget)
      if (rel === '..' || rel.startsWith('..\\') || path.win32.isAbsolute(rel)) {
        return {
          level: 'scope',
          rule: 'remote-workspace-scope',
          reason: `Path is outside remote workspace (${effectiveWs})`,
        }
      }
      return null
    }
    const cleanWs = path.posix.resolve('/', effectiveWs.replace(/\\/g, '/'))
    const cleanTarget = path.posix.resolve('/', normalized)
    if (cleanTarget !== cleanWs && !cleanTarget.startsWith(cleanWs === '/' ? '/' : `${cleanWs}/`)) {
      return {
        level: 'scope',
        rule: 'remote-workspace-scope',
        reason: `Path is outside remote workspace (${cleanWs})`,
      }
    }
  }
  return null
}
