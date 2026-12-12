import { isRemoteWorkspaceKey, parseWorkspaceLocation } from './workspaceLocation'

export interface NormalizedOverviewPath {
  displayPath: string
  workspacePath: string | null
  name: string
}

export interface OverviewLinkItem {
  url: string
  label: string
  host: string
}

export interface ScannedMessageBlocks {
  filePaths: string[]
  skills: Array<{ name: string; location: string | null }>
  proseLines: string[]
}

const FILE_OPEN_RE = /^<file path="([^"\n]+)">/
const SKILL_OPEN_RE = /^<skill name="([^"\n]+)"(?:\s+location="([^"\n]+)")?>/
const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/
const URL_RE = /\bhttps?:\/\/[^\s<>"{}|\\^`[\]]+/gi
const TRAILING_PUNCT_RE = /[.,:;!?'"\]}>]+$/
const MAX_LINK_LABEL = 48

function resolveSegments(parts: string[], isAbsolute: boolean): { path: string; escaped: boolean } {
  const stack: string[] = []
  let escaped = false
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!isAbsolute) {
        escaped = true
        stack.push('..')
      }
    } else {
      stack.push(part)
    }
  }
  const joined = stack.join('/')
  return { path: isAbsolute ? `/${joined}` : joined, escaped }
}

function normalizeSlashPath(raw: string): string {
  return raw.trim().replace(/\\/g, '/')
}

/** A workspace root as a filesystem path: an SSH key stands for its remote cwd. */
function workspaceRootPath(cwd: string): string {
  if (!isRemoteWorkspaceKey(cwd)) return cwd
  try {
    const parsed = parseWorkspaceLocation(cwd)
    return parsed.kind === 'remote' ? parsed.remoteCwd : cwd
  } catch {
    return cwd
  }
}

export function normalizeOverviewPath(rawPath: string, cwd: string): NormalizedOverviewPath | null {
  const cleaned = normalizeSlashPath(rawPath)
  if (!cleaned) return null
  const normCwd = normalizeSlashPath(workspaceRootPath(cwd)).replace(/\/+$/, '')

  if (cleaned.startsWith('~/') || cleaned === '~') {
    const name = cleaned.split('/').filter(Boolean).pop() ?? cleaned
    return { displayPath: cleaned, workspacePath: null, name }
  }

  const isDriveAbs = /^[a-zA-Z]:\//.test(cleaned)
  const isPosixAbs = cleaned.startsWith('/')
  if (isPosixAbs || isDriveAbs) {
    const drivePrefix = isDriveAbs ? cleaned.slice(0, 2) : ''
    const rest = isDriveAbs ? cleaned.slice(2) : cleaned
    const resolved = `${drivePrefix}${resolveSegments(rest.split('/'), true).path}`
    const cwdPrefix = normCwd ? `${normCwd}/` : ''
    const insideWorkspace =
      cwdPrefix.length > 1 &&
      (isDriveAbs
        ? resolved.toLowerCase().startsWith(cwdPrefix.toLowerCase())
        : resolved.startsWith(cwdPrefix))
    const workspacePath = insideWorkspace ? resolved.slice(cwdPrefix.length) : null
    const displayPath = workspacePath ?? resolved
    const name = displayPath.split('/').filter(Boolean).pop() ?? displayPath
    return { displayPath, workspacePath, name }
  }

  const resolved = resolveSegments(cleaned.split('/'), false)
  if (!resolved.path) return null
  const workspacePath = resolved.escaped ? null : resolved.path
  const name = resolved.path.split('/').filter(Boolean).pop() ?? resolved.path
  return { displayPath: resolved.path, workspacePath, name }
}

function piArtifactSubpath(normalized: string): string | null {
  const lower = normalized.toLowerCase()
  const marker = '.pi/artifacts/'
  if (lower.startsWith(marker)) return lower.slice(marker.length)
  const idx = lower.indexOf(`/${marker}`)
  if (idx === -1) return null
  return lower.slice(idx + marker.length + 1)
}

export function isUnderPiArtifacts(normalized: string): boolean {
  return piArtifactSubpath(normalized) !== null
}

export function isExcludedPiArtifact(normalized: string): boolean {
  const sub = piArtifactSubpath(normalized)
  if (sub === null) return false
  return !sub || sub.endsWith('.jsonl') || sub.startsWith('tasks/sessions/')
}

export function upsertOrdered<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
}

function isClosingFence(line: string, char: '`' | '~', length: number): boolean {
  const trimmed = line.replace(/^\s{0,3}/, '').trimEnd()
  if (trimmed.length < length) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== char) return false
  }
  return true
}

/** Single-pass O(N) scanner skipping <file>, <skill>, and CommonMark fenced code blocks. */
export function scanOverviewMessageText(text: string): ScannedMessageBlocks {
  const filePaths: string[] = []
  const skills: Array<{ name: string; location: string | null }> = []
  const proseLines: string[] = []

  let mode: 'prose' | 'file' | 'skill' | 'fence' = 'prose'
  let fenceChar: '`' | '~' = '`'
  let fenceLen = 3

  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (mode === 'file') {
      if (line === '</file>') mode = 'prose'
      continue
    }
    if (mode === 'skill') {
      if (line === '</skill>') mode = 'prose'
      continue
    }
    if (mode === 'fence') {
      if (isClosingFence(line, fenceChar, fenceLen)) mode = 'prose'
      continue
    }

    const fileMatch = FILE_OPEN_RE.exec(line)
    if (fileMatch?.[1]) {
      filePaths.push(fileMatch[1])
      if (!line.endsWith('</file>')) mode = 'file'
      continue
    }
    const skillMatch = SKILL_OPEN_RE.exec(line)
    if (skillMatch?.[1]) {
      skills.push({ name: skillMatch[1].trim(), location: skillMatch[2]?.trim() || null })
      if (!line.endsWith('</skill>')) mode = 'skill'
      continue
    }
    const fenceMatch = FENCE_OPEN_RE.exec(line)
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1]
      const ch = marker[0] === '~' ? '~' : '`'
      // CommonMark: backtick info strings cannot contain backticks
      const info = line.slice(fenceMatch[0].length)
      if (ch === '~' || !info.includes('`')) {
        fenceChar = ch
        fenceLen = marker.length
        mode = 'fence'
        continue
      }
    }

    proseLines.push(line)
  }

  return { filePaths, skills, proseLines }
}

function cleanCandidateUrl(raw: string): string {
  let url = raw.replace(TRAILING_PUNCT_RE, '')
  while (url.endsWith(')')) {
    const opens = (url.match(/\(/g) ?? []).length
    const closes = (url.match(/\)/g) ?? []).length
    if (closes > opens) url = url.slice(0, -1).replace(TRAILING_PUNCT_RE, '')
    else break
  }
  return url
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local')
  )
}

function formatLinkLabel(parsed: URL): string {
  const pathPart = parsed.pathname === '/' ? '' : parsed.pathname
  const combined = `${parsed.hostname}${pathPart}`
  return combined.length > MAX_LINK_LABEL ? `${combined.slice(0, MAX_LINK_LABEL - 1)}…` : combined
}

export function collectOverviewLinksFromLines(
  lines: readonly string[],
  links: Map<string, OverviewLinkItem>
): void {
  for (const line of lines) {
    if (!line.includes('http://') && !line.includes('https://')) continue
    for (const match of line.matchAll(URL_RE)) {
      const candidate = cleanCandidateUrl(match[0])
      try {
        const parsed = new URL(candidate)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
        if (isLocalOrPrivateHost(parsed.hostname)) continue
        const href = parsed.href
        upsertOrdered(links, href, {
          url: href,
          host: parsed.hostname,
          label: formatLinkLabel(parsed),
        })
      } catch {
        // ignore malformed URLs
      }
    }
  }
}
