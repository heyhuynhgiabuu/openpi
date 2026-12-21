import path from 'node:path'
import { countDiffLines } from '../../src/lib/diffCount'
import type { GitFileDiff } from '../../src/lib/ipc'
import { isPathInside } from '../hostConfig'
import { isRemoteReadBlocked } from './fileHelpers'

const SIMPLE_ESCAPES: Readonly<Record<string, number>> = {
  '"': 0x22,
  '\\': 0x5c,
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
}

/** Decode a git C-quoted path token (including octal UTF-8 byte escapes `\ooo`). */
export function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"') || trimmed.length < 2) {
    return trimmed
  }
  const inner = trimmed.slice(1, -1)
  const bytes: number[] = []
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch !== '\\' || i + 1 >= inner.length) {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = inner[i + 1]
    const octal = inner.slice(i + 1, i + 4)
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(Number.parseInt(octal, 8))
      i += 3
      continue
    }
    const mapped = SIMPLE_ESCAPES[next]
    if (mapped !== undefined) {
      bytes.push(mapped)
      i += 1
      continue
    }
    bytes.push(...Buffer.from(next, 'utf8'))
    i += 1
  }
  return Buffer.from(bytes).toString('utf8')
}

function readQuotedToken(line: string, start: number): { token: string; next: number } | null {
  if (line[start] !== '"') return null
  let i = start + 1
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '"') {
      return { token: line.slice(start, i + 1), next: i + 1 }
    }
    i += 1
  }
  return null
}

function stripDiffPrefix(filePath: string, prefix: 'a/' | 'b/'): string {
  return filePath.startsWith(prefix) ? filePath.slice(2) : filePath
}

function parseDiffGitHeaderLine(firstLine: string): string[] | null {
  const prefix = 'diff --git '
  if (!firstLine.startsWith(prefix)) return null
  const rest = firstLine.slice(prefix.length)
  if (!rest) return null

  if (rest[0] === '"') {
    const first = readQuotedToken(rest, 0)
    if (!first || rest[first.next] !== ' ') return null
    const secondStart = first.next + 1
    if (rest[secondStart] === '"') {
      const second = readQuotedToken(rest, secondStart)
      if (!second || second.next !== rest.length) return null
      return [
        stripDiffPrefix(unquoteGitPath(first.token), 'a/'),
        stripDiffPrefix(unquoteGitPath(second.token), 'b/'),
      ]
    }
    const secondRaw = rest.slice(secondStart)
    if (!secondRaw.startsWith('b/')) return null
    return [stripDiffPrefix(unquoteGitPath(first.token), 'a/'), stripDiffPrefix(secondRaw, 'b/')]
  }

  if (rest.includes('"')) {
    const quoteIdx = rest.indexOf(' "')
    if (quoteIdx === -1) return null
    const firstRaw = rest.slice(0, quoteIdx)
    const second = readQuotedToken(rest, quoteIdx + 1)
    if (!second || second.next !== rest.length || !firstRaw.startsWith('a/')) return null
    return [stripDiffPrefix(firstRaw, 'a/'), stripDiffPrefix(unquoteGitPath(second.token), 'b/')]
  }

  if (!rest.startsWith('a/')) return null
  const candidates: Array<[string, string]> = []
  let idx = rest.indexOf(' b/', 2)
  while (idx !== -1) {
    candidates.push([rest.slice(2, idx), rest.slice(idx + 3)])
    idx = rest.indexOf(' b/', idx + 3)
  }
  if (candidates.length === 0) return null
  const exact = candidates.find(([oldPath, newPath]) => oldPath === newPath)
  if (exact) return [exact[0], exact[1]]
  // Fail closed when multiple ` b/` splits exist so no blocked path can hide.
  if (candidates.length === 1) return [candidates[0][0], candidates[0][1]]
  return null
}

function isDiffHeaderLine(section: string): boolean {
  return (
    section.startsWith('diff --git ') ||
    section.startsWith('diff --cc ') ||
    section.startsWith('diff --combined ')
  )
}

function collectCombinedHeaderPath(firstLine: string): string[] | null {
  const match = /^diff --(?:cc|combined) (.+)$/.exec(firstLine)
  if (!match) return null
  const raw = match[1].trim()
  if (!raw) return null
  return [unquoteGitPath(raw)]
}

function collectSectionPaths(section: string): string[] | null {
  const nl = section.indexOf('\n')
  const firstLine = (nl === -1 ? section : section.slice(0, nl)).replace(/\r$/, '')
  const headerPaths = firstLine.startsWith('diff --git ')
    ? parseDiffGitHeaderLine(firstLine)
    : collectCombinedHeaderPath(firstLine)
  if (!headerPaths) return null

  const paths = [...headerPaths]
  for (const rawLine of section.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (line.startsWith('@@ ') || line.startsWith('@@@ ')) break
    const renameMatch = /^(?:rename|copy) (?:from|to) (.+)$/.exec(line)
    if (renameMatch) {
      paths.push(unquoteGitPath(renameMatch[1]))
      continue
    }
    const markerMatch = /^(\+\+\+|---) (.+)$/.exec(line)
    if (markerMatch) {
      const parsed = unquoteGitPath(markerMatch[2])
      if (parsed === '/dev/null') continue
      const expectedPrefix = markerMatch[1] === '---' ? 'a/' : 'b/'
      paths.push(stripDiffPrefix(parsed, expectedPrefix))
    }
  }
  return paths
}

function isBlockedPatchPath(cwd: string, relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || path.isAbsolute(relPath)) return true
  const full = path.resolve(cwd, relPath)
  return !isPathInside(cwd, full) || isRemoteReadBlocked(full, cwd)
}

export function stripProtectedPatchSections(
  rawPatch: string,
  cwd: string
): { rawPatch: string; modified: boolean } {
  if (!/^diff --(?:git|cc|combined) /m.test(rawPatch)) return { rawPatch, modified: false }
  const sections = rawPatch.split(/(?=^diff --(?:git|cc|combined) )/m)
  const kept: string[] = []
  let modified = false
  for (const section of sections) {
    if (!isDiffHeaderLine(section)) {
      kept.push(section)
      continue
    }
    const paths = collectSectionPaths(section)
    if (!paths || paths.some((rel) => isBlockedPatchPath(cwd, rel))) {
      modified = true
      continue
    }
    kept.push(section)
  }
  return { rawPatch: kept.join(''), modified }
}

export function sanitizeGitFileDiff(cwd: string, diff: GitFileDiff): GitFileDiff {
  const filtered = stripProtectedPatchSections(diff.rawPatch, cwd)
  if (!filtered.modified) return diff
  const { added, removed } = countDiffLines(filtered.rawPatch)
  return {
    ...diff,
    rawPatch: filtered.rawPatch,
    totalAdded: added,
    totalRemoved: removed,
    isNew: false,
    isDeleted: false,
    oldContent: undefined,
    newContent: undefined,
    truncatedFromBytes: undefined,
  }
}

export function filterGitDiffMap(
  cwd: string,
  map: Record<string, GitFileDiff> | null
): Record<string, GitFileDiff> | null {
  if (!map) return null
  const out: Record<string, GitFileDiff> = {}
  for (const [key, value] of Object.entries(map)) {
    if (isBlockedPatchPath(cwd, key)) continue
    const filtered = stripProtectedPatchSections(value.rawPatch, cwd)
    if (filtered.modified) continue
    out[key] = value
  }
  return out
}
