/**
 * protectedPaths — main-process policy for sensitive filesystem locations.
 *
 * Authority: Electron main owns all filesystem mutation decisions. The renderer
 * is intent-only; it must not bypass this module when requesting writes, stages,
 * or commits.
 *
 * Protection categories:
 *   HARD   — blocked unconditionally (private keys, auth material)
 *   SOFT   — warns and requires explicit confirmation (shell profiles, Pi config)
 *   SCOPE  — blocked when path is outside the trusted workspace boundary
 */

import path from 'node:path'
import {
  canonicalizeLocalPath,
  clearHardProtectedRoots,
  homeDir,
  isExact,
  isExactHome,
  isUnder,
  isUnderExtraHardRoot,
  isUnderHome,
  registerHardProtectedRoots,
} from './protectedPathsNorm'
export { canonicalizeLocalPath, clearHardProtectedRoots, registerHardProtectedRoots }

export type ProtectionLevel = 'hard' | 'soft' | 'scope'

export type PathViolation = {
  /** Matched rule label for logging / telemetry */
  rule: string
  /** 'hard' = blocked unconditionally; 'soft' = requires confirmation; 'scope' = outside workspace */
  level: ProtectionLevel
  /** Human-readable reason to surface in UI */
  reason: string
}

type ProtectedRule = {
  rule: string
  level: ProtectionLevel
  reason: string
  /** Returns true when targetPath matches this rule */
  matches: (targetPath: string) => boolean
}

function hasGitMetadataSegment(targetPath: string): boolean {
  return targetPath.split(/[\\/]/).some((segment) => segment.toLowerCase() === '.git')
}

const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist'])
const SSH_PRIVATE_KEY_RE = /^id_(?:rsa|ed25519|ecdsa|dsa|ed25519_sk|ecdsa_sk)$/i

function isEnvSecretFile(targetPath: string): boolean {
  const base = path.basename(targetPath).toLowerCase()
  if (base === '.env') return true
  return base.startsWith('.env.') && !SAFE_ENV_TEMPLATES.has(base)
}

function isSshPrivateKeyFile(targetPath: string): boolean {
  return SSH_PRIVATE_KEY_RE.test(path.basename(targetPath))
}

function isPiMemoryFile(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, '/').toLowerCase()
  return (
    normalized.endsWith('/.pi/memory.md') ||
    isExactHome(targetPath, '.pi', 'MEMORY.md') ||
    isExactHome(targetPath, '.pi', 'agent', 'MEMORY.md')
  )
}

function isProjectPiExecutableConfig(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, '/').toLowerCase()
  return (
    /\/\.pi\/(?:extensions|agents)(?:\/|$)/.test(normalized) ||
    normalized.endsWith('/.pi/mcp.json') ||
    normalized.endsWith('/.pi/settings.json')
  )
}

const HARD_RULES: ProtectedRule[] = [
  {
    rule: 'ssh-dir',
    level: 'hard',
    reason: 'Access to ~/.ssh could expose or overwrite private SSH keys.',
    matches: (p) => isUnderHome(p, '.ssh'),
  },
  {
    rule: 'ssh-private-key',
    level: 'hard',
    reason: 'Direct access to SSH private key files is blocked.',
    matches: (p) => isSshPrivateKeyFile(p),
  },
  {
    rule: 'aws-credentials',
    level: 'hard',
    reason: 'Access to ~/.aws could expose or overwrite AWS cloud credentials.',
    matches: (p) => isUnderHome(p, '.aws'),
  },
  {
    rule: 'kube-config',
    level: 'hard',
    reason: 'Access to ~/.kube could expose or overwrite Kubernetes cluster credentials.',
    matches: (p) => isUnderHome(p, '.kube'),
  },
  {
    rule: 'env-secrets',
    level: 'hard',
    reason: 'Environment secret files (.env / .env.*) are hard-protected.',
    matches: (p) => isEnvSecretFile(p),
  },
  {
    rule: 'shell-history-auth',
    level: 'hard',
    reason: 'Shell history and auth credential files are hard-protected.',
    matches: (p) =>
      isExactHome(p, '.bash_history') ||
      isExactHome(p, '.zsh_history') ||
      isExactHome(p, '.fish_history') ||
      isExactHome(p, '.local', 'share', 'fish', 'fish_history') ||
      isExactHome(p, '.netrc') ||
      isExactHome(p, '.npmrc') ||
      isExactHome(p, '.pypirc') ||
      isExactHome(p, '.git-credentials') ||
      isExactHome(p, '.docker', 'config.json'),
  },
  {
    rule: 'gnupg-dir',
    level: 'hard',
    reason: 'Access to ~/.gnupg could expose or overwrite GPG keys and trust chains.',
    matches: (p) => isUnderHome(p, '.gnupg'),
  },
  {
    rule: 'pi-auth-storage',
    level: 'hard',
    reason: 'OpenPi manages model credentials through safeStorage — direct access is blocked.',
    matches: (p) =>
      isUnderHome(p, '.pi', 'agent', 'auth') || isExactHome(p, '.pi', 'agent', 'auth.json'),
  },
  {
    rule: 'git-objects',
    level: 'hard',
    reason: 'Writing directly into .git/objects can corrupt repository history.',
    matches: (p) => /[/\\]\.git[/\\]objects([/\\]|$)/i.test(p),
  },
  {
    rule: 'git-metadata',
    level: 'hard',
    reason: 'Direct .git metadata access can alter hooks or Git configuration; use git commands.',
    matches: (p) => hasGitMetadataSegment(p),
  },
  {
    rule: 'system-auth-files',
    level: 'hard',
    reason: 'System authentication and sudoers files are hard-protected.',
    matches: (p) =>
      /^(?:[a-z]:)?[\\/](?:private[\\/])?etc[\\/](?:shadow|passwd|sudoers(?:$|[\\/])|sudoers\.d(?:$|[\\/]))/i.test(
        p
      ),
  },
  {
    rule: 'openpi-app-data',
    level: 'hard',
    reason: 'OpenPi application data (openpi.sqlite, known hosts, credentials) is hard-protected.',
    matches: (p) => isUnderExtraHardRoot(p),
  },
]

const SOFT_RULES: ProtectedRule[] = [
  {
    rule: 'shell-profile-zsh',
    level: 'soft',
    reason: 'Modifying ~/.zshrc or ~/.zprofile affects your shell environment for all sessions.',
    matches: (p) => isExact(p, homeDir('.zshrc')) || isExact(p, homeDir('.zprofile')),
  },
  {
    rule: 'shell-profile-bash',
    level: 'soft',
    reason: 'Modifying bash startup files affects your shell environment for all sessions.',
    matches: (p) =>
      isExact(p, homeDir('.bashrc')) ||
      isExact(p, homeDir('.bash_profile')) ||
      isExact(p, homeDir('.profile')),
  },
  {
    rule: 'shell-profile-fish',
    level: 'soft',
    reason: 'Modifying Fish config affects your shell environment for all sessions.',
    matches: (p) => isUnder(p, homeDir('.config', 'fish')),
  },
  {
    rule: 'pi-global-settings',
    level: 'soft',
    reason:
      '~/.pi/agent/settings.json controls Pi global configuration; review before applying changes.',
    matches: (p) =>
      isExact(p, homeDir('.pi', 'agent', 'settings.json')) ||
      isExact(p, homeDir('.pi', 'agent', 'AGENTS.md')) ||
      isExact(p, homeDir('.pi', 'agent', 'CLAUDE.md')),
  },
  {
    rule: 'git-config',
    level: 'soft',
    reason: 'Modifying ~/.gitconfig changes your global Git identity and behaviour.',
    matches: (p) => isExact(p, homeDir('.gitconfig')) || isExact(p, homeDir('.gitconfig_global')),
  },
  {
    rule: 'pi-memory',
    level: 'soft',
    reason: 'Curated MEMORY.md files require explicit user approval before modification.',
    matches: (p) => isPiMemoryFile(p),
  },
  {
    rule: 'pi-project-config',
    level: 'soft',
    reason: 'Project .pi extensions, MCP, and settings files require explicit user approval.',
    matches: (p) => isProjectPiExecutableConfig(p),
  },
]

function evaluateRules(
  candidates: readonly string[],
  rules: readonly ProtectedRule[]
): PathViolation | null {
  for (const rule of rules) {
    if (candidates.some((candidate) => rule.matches(candidate))) {
      return { rule: rule.rule, level: rule.level, reason: rule.reason }
    }
  }
  return null
}

/**
 * Check whether targetPath (both lexical and canonical realpath) is protected.
 */
export function checkProtectedPath(
  targetPath: string,
  workspacePath?: string | null
): PathViolation | null {
  const resolved = path.resolve(targetPath)
  const canonical = canonicalizeLocalPath(resolved)
  const candidates = canonical === resolved ? [resolved] : [resolved, canonical]

  const hard = evaluateRules(candidates, HARD_RULES)
  if (hard) return hard

  const soft = evaluateRules(candidates, SOFT_RULES)
  if (soft) return soft

  if (workspacePath) {
    const resolvedWs = path.resolve(workspacePath)
    const canonicalWs = canonicalizeLocalPath(resolvedWs)
    if (!isUnder(canonical, canonicalWs)) {
      return {
        rule: 'outside-workspace',
        level: 'scope',
        reason: `Path is outside the active workspace (${path.basename(resolvedWs)}). Confirm before accessing.`,
      }
    }
  }

  return null
}

export function isHardBlocked(targetPath: string): boolean {
  const resolved = path.resolve(targetPath)
  const canonical = canonicalizeLocalPath(resolved)
  const candidates = canonical === resolved ? [resolved] : [resolved, canonical]
  return evaluateRules(candidates, HARD_RULES) !== null
}

/**
 * Filter a list of file paths, returning only those that pass all HARD rules.
 * Safe to call in Git stage/commit handlers to prevent accidentally staging
 * protected files that the Pi agent or a buggy renderer included in the set.
 */
export function filterBlockedPaths(
  filePaths: string[],
  baseCwd?: string
): {
  allowed: string[]
  blocked: Array<{ path: string; violation: PathViolation }>
} {
  const allowed: string[] = []
  const blocked: Array<{ path: string; violation: PathViolation }> = []

  for (const filePath of filePaths) {
    const resolved = baseCwd ? path.resolve(baseCwd, filePath) : filePath
    const violation = checkProtectedPath(resolved)
    if (violation && violation.level === 'hard') {
      blocked.push({ path: filePath, violation })
    } else {
      allowed.push(filePath)
    }
  }

  return { allowed, blocked }
}
