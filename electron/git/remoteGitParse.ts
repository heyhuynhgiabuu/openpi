import path from 'node:path'
import { countDiffLines } from '../../src/lib/diffCount'
import type { GitChangedFile, GitFileDiff, GitStatusResult } from '../../src/lib/ipc'
import { effectiveStatus } from './gitInternal'

export function sanitizeGitRef(ref: string): string | null {
  if (
    !ref ||
    ref.startsWith('-') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.endsWith('.')
  ) {
    return null
  }
  if (
    ref.includes('..') ||
    ref.includes('@{') ||
    ref.includes('//') ||
    ref.endsWith('.lock') ||
    /[\s:\\~^?*[\]]/.test(ref)
  ) {
    return null
  }
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return null
  }
  return ref
}

export function sanitizeRelativeGitPath(filePath: string): string | null {
  if (!filePath || filePath.includes('\0') || filePath.startsWith('/')) return null
  const normalized = path.posix.normalize(filePath).replace(/^\/+/, '')
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null
  }
  return normalized
}

export function emptyRemoteFileDiff(filePath: string): GitFileDiff {
  return {
    path: filePath,
    rawPatch: '',
    totalAdded: 0,
    totalRemoved: 0,
    isNew: false,
    isDeleted: false,
  }
}

export function buildRemoteDiffResult(
  safePath: string,
  rawPatch: string,
  oldContent: string | undefined,
  newContent: string | undefined,
  allowNew: boolean
): GitFileDiff {
  const { added, removed } = countDiffLines(rawPatch)
  return {
    path: safePath,
    rawPatch,
    oldContent,
    newContent,
    totalAdded: added,
    totalRemoved: removed,
    isNew: allowNew && added > 0 && removed === 0,
    isDeleted: removed > 0 && added === 0,
  }
}

export interface NumstatCounts {
  added: number
  removed: number
}

/**
 * Parse `git diff --numstat --no-color -z` output into per-path added/removed counts.
 * Handles normal rows (`added\tremoved\tpath\0`) and rename rows (`added\tremoved\t\0old\0new\0`).
 */
export function parseNumstatZ(output: string): Map<string, NumstatCounts> {
  const counts = new Map<string, NumstatCounts>()
  if (!output) return counts
  const tokens = output.split('\0')
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    const parts = token.split('\t')
    if (parts.length < 3) continue
    const rawAdded = parts[0]
    const rawRemoved = parts[1]
    let targetPath = parts.slice(2).join('\t')
    if (targetPath === '') {
      // Rename entry: `added\tremoved\t\0oldPath\0newPath\0`
      const nextPath = tokens[i + 2]
      i += 2
      if (!nextPath) continue
      targetPath = nextPath
    }
    if (rawAdded === '-' || rawRemoved === '-') continue
    const added = Number.parseInt(rawAdded, 10)
    const removed = Number.parseInt(rawRemoved, 10)
    if (!Number.isFinite(added) || !Number.isFinite(removed)) continue
    counts.set(targetPath, { added, removed })
  }
  return counts
}

interface ParsedBranchHeader {
  branch: string
  upstream: string | null
  ahead: number
  behind: number
  isDetached: boolean
}

function parseBranchHeader(header: string): ParsedBranchHeader {
  const body = header.startsWith('## ') ? header.slice(3).trim() : header.trim()
  if (!body || body.startsWith('HEAD (no branch)')) {
    return { branch: 'HEAD', upstream: null, ahead: 0, behind: 0, isDetached: true }
  }
  if (body.startsWith('No commits yet on ')) {
    return {
      branch: body.slice('No commits yet on '.length).trim(),
      upstream: null,
      ahead: 0,
      behind: 0,
      isDetached: false,
    }
  }
  let ahead = 0
  let behind = 0
  let refPart = body
  const bracketMatch = / \[([^\]]+)\]$/.exec(body)
  if (bracketMatch) {
    refPart = body.slice(0, bracketMatch.index)
    const aheadMatch = /ahead (\d+)/.exec(bracketMatch[1])
    const behindMatch = /behind (\d+)/.exec(bracketMatch[1])
    if (aheadMatch) ahead = Number.parseInt(aheadMatch[1], 10)
    if (behindMatch) behind = Number.parseInt(behindMatch[1], 10)
  }
  const dots = refPart.indexOf('...')
  if (dots >= 0) {
    return {
      branch: refPart.slice(0, dots),
      upstream: refPart.slice(dots + 3) || null,
      ahead,
      behind,
      isDetached: false,
    }
  }
  return { branch: refPart, upstream: null, ahead, behind, isDetached: false }
}

/**
 * Parse `git status --porcelain=v1 --branch --untracked-files=all -z` + numstat outputs
 * into OpenPi's `GitStatusResult`. Pure function — zero I/O.
 */
export function parseRemoteGitStatus(
  porcelainZ: string,
  unstagedNumstatZ: string,
  stagedNumstatZ: string,
  stashCount: number
): GitStatusResult {
  const unstagedMap = parseNumstatZ(unstagedNumstatZ)
  const stagedMap = parseNumstatZ(stagedNumstatZ)
  const tokens = porcelainZ.split('\0')

  let branchInfo: ParsedBranchHeader = {
    branch: '',
    upstream: null,
    ahead: 0,
    behind: 0,
    isDetached: false,
  }
  const files: GitChangedFile[] = []
  let hasConflicts = false

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    if (token.startsWith('## ')) {
      branchInfo = parseBranchHeader(token)
      continue
    }
    if (token.length < 4) continue
    const index = token[0]
    const workingDir = token[1]
    const filePath = token.slice(3)
    if (index === 'R' || index === 'C' || workingDir === 'R' || workingDir === 'C') {
      // Porcelain v1 `-z` emits `XY newPath\0origPath\0` for renames/copies; skip origPath.
      i += 1
    }
    if (!filePath) continue
    const isConflict =
      (index === 'A' && workingDir === 'A') || (index === 'D' && workingDir === 'D')
    const status = isConflict ? 'U' : effectiveStatus(index, workingDir)
    if (status === 'U') hasConflicts = true
    const isStaged = index !== ' ' && index !== '?' && index !== '!' && index !== ''
    const stagedStats = stagedMap.get(filePath) ?? { added: 0, removed: 0 }
    const unstagedStats = unstagedMap.get(filePath) ?? { added: 0, removed: 0 }
    const stats = isStaged
      ? {
          added: stagedStats.added + unstagedStats.added,
          removed: stagedStats.removed + unstagedStats.removed,
        }
      : unstagedStats

    files.push({
      path: filePath,
      status,
      staged: isStaged,
      added: stats.added,
      removed: stats.removed,
    })
  }

  return {
    branch: branchInfo.branch,
    upstream: branchInfo.upstream,
    ahead: branchInfo.ahead,
    behind: branchInfo.behind,
    isDetached: branchInfo.isDetached,
    hasConflicts,
    operation: 'none',
    stashCount,
    totalAdded: files.reduce((sum, f) => sum + f.added, 0),
    totalRemoved: files.reduce((sum, f) => sum + f.removed, 0),
    files,
  }
}

export function buildWorkspaceStatusMap(
  files: readonly GitChangedFile[],
  repoRoot: string,
  workspaceCwd: string
): Map<string, string> {
  const statusMap = new Map<string, string>()
  const normRepo = path.posix.normalize(repoRoot).replace(/\/+$/, '') || '/'
  const normWs = path.posix.normalize(workspaceCwd).replace(/\/+$/, '') || '/'
  const prefix = path.posix.relative(normRepo, normWs)
  if (prefix === '..' || prefix.startsWith('../')) return statusMap
  const stripPrefix = prefix && prefix !== '.' ? `${prefix}/` : ''
  for (const file of files) {
    if (!stripPrefix) {
      statusMap.set(file.path, file.status)
    } else if (file.path.startsWith(stripPrefix)) {
      statusMap.set(file.path.slice(stripPrefix.length), file.status)
    }
  }
  return statusMap
}
