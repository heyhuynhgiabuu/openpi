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

export function normalizeOverviewPath(rawPath: string, cwd: string): NormalizedOverviewPath | null {
  const cleaned = normalizeSlashPath(rawPath)
  if (!cleaned) return null
  const normCwd = normalizeSlashPath(cwd).replace(/\/+$/, '')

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

function stripSkippedBlocks(text: string): string {
  const out: string[] = []
  let cursor = 0
  const len = text.length

  while (cursor < len) {
    const nextFile = text.indexOf('<file ', cursor)
    const nextSkill = text.indexOf('<skill ', cursor)
    const nextFence = text.indexOf('```', cursor)
    let next = -1
    let kind: 'file' | 'skill' | 'fence' | null = null

    if (nextFile !== -1 && (next === -1 || nextFile < next)) {
      next = nextFile
      kind = 'file'
    }
    if (nextSkill !== -1 && (next === -1 || nextSkill < next)) {
      next = nextSkill
      kind = 'skill'
    }
    if (nextFence !== -1 && (next === -1 || nextFence < next)) {
      next = nextFence
      kind = 'fence'
    }

    if (next === -1 || !kind) {
      out.push(text.slice(cursor))
      break
    }

    out.push(text.slice(cursor, next))
    if (kind === 'file') {
      const end = text.indexOf('</file>', next)
      cursor = end === -1 ? len : end + '</file>'.length
    } else if (kind === 'skill') {
      const end = text.indexOf('</skill>', next)
      cursor = end === -1 ? len : end + '</skill>'.length
    } else {
      const end = text.indexOf('```', next + 3)
      cursor = end === -1 ? len : end + 3
    }
  }

  return out.join(' ')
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

export function collectOverviewLinks(text: string, links: Map<string, OverviewLinkItem>): void {
  if (!text.includes('http://') && !text.includes('https://')) return
  const clean = stripSkippedBlocks(text)
  for (const match of clean.matchAll(URL_RE)) {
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
