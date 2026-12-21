/** Pure async workspace content grep for Electron main (`pi-env` listFiles + async fs fallback). */

import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { z } from 'zod'
import type { FffGrepMatch } from '../../src/lib/ipc'
import { listLocalPiEnvFiles } from '../pi/durable/fileSearch'
import { WORKSPACE_SEARCH_SKIP_DIRS } from './fffFallback'
import { isHardBlocked } from './protectedPaths'
import { isPathInside } from '../../daemon/hostConfig'

const MAX_FILE_SIZE = 10_000_000
const BINARY_PROBE_BYTES = 8_192
const READ_BATCH_SIZE = 16
const MAX_REGEX_FILE_MS = 250

const rawRegexMatchesSchema = z.array(
  z.object({ index: z.number().int().nonnegative(), text: z.string() })
)

const REGEX_SCAN_SCRIPT = new vm.Script(`(() => {
  const re = new RegExp(pattern, flags), raw = [];
  for (let m; raw.length < limit && (m = re.exec(content)) !== null; ) {
    if (m[0].length > 0) {
      let lb = 0;
      while (lb < m[0].length && (m[0].charCodeAt(lb) === 10 || m[0].charCodeAt(lb) === 13)) lb += 1;
      if (lb < m[0].length) raw.push({ index: m.index, text: m[0] });
    } else {
      if (re.lastIndex >= content.length) break;
      re.lastIndex += 1;
    }
  }
  return JSON.stringify(raw);
})()`)

export interface WorkspaceGrepOpts {
  mode?: 'plain' | 'regex' | 'fuzzy'
  smartCase?: boolean
  maxMatchesPerFile?: number
  timeBudgetMs?: number
  beforeContext?: number
  afterContext?: number
}

export interface WorkspaceGrepDeps {
  listFiles?: (cwd: string, timeoutMs: number) => Promise<string[] | null>
}

function hasSkippedSegment(relPath: string): boolean {
  return relPath
    .split('/')
    .some((seg) => !seg || seg.startsWith('.') || WORKSPACE_SEARCH_SKIP_DIRS.has(seg))
}

function resolveContainedPath(rootDir: string, relPath: string): string | null {
  const resolved = path.resolve(rootDir, relPath)
  const rel = path.relative(rootDir, resolved)
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? null : resolved
}

async function walkWorkspaceFilesAsync(rootDir: string, deadline: number): Promise<string[]> {
  const files: string[] = []
  const stack = ['']

  while (stack.length > 0 && Date.now() < deadline) {
    const relDir = stack.pop() ?? ''
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => null)
    if (!entries) continue
    for (const entry of entries) {
      if (Date.now() >= deadline) break
      if (entry.name.startsWith('.') || WORKSPACE_SEARCH_SKIP_DIRS.has(entry.name)) continue
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) stack.push(childRel)
      else if (entry.isFile()) files.push(childRel)
    }
  }
  return files
}

interface RawMatch {
  index: number
  text: string
}

function leadingLineBreaks(text: string): number {
  let count = 0
  while (count < text.length && (text.charCodeAt(count) === 10 || text.charCodeAt(count) === 13)) {
    count += 1
  }
  return count
}

function formatRawMatches(
  content: string,
  relativePath: string,
  raw: readonly RawMatch[]
): FffGrepMatch[] {
  const matches: FffGrepMatch[] = []
  let lineNumber = 1
  let lastScannedOffset = 0
  const fileName = path.basename(relativePath)

  for (const item of raw) {
    const leadingBreaks = leadingLineBreaks(item.text)
    if (leadingBreaks >= item.text.length) continue
    const effectiveIndex = item.index + leadingBreaks
    const remaining = item.text.slice(leadingBreaks)
    const innerBreak = remaining.search(/[\r\n]/)
    const visibleLen = innerBreak === -1 ? remaining.length : innerBreak

    for (let i = lastScannedOffset; i < effectiveIndex; i += 1) {
      if (content.charCodeAt(i) === 10) lineNumber += 1
    }
    lastScannedOffset = effectiveIndex

    const lineStart = effectiveIndex > 0 ? content.lastIndexOf('\n', effectiveIndex - 1) + 1 : 0
    let lineEnd = content.indexOf('\n', effectiveIndex)
    if (lineEnd === -1) lineEnd = content.length
    const trimmedEnd =
      lineEnd > lineStart && content.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd
    const lineContent = content.slice(lineStart, trimmedEnd)
    const start = effectiveIndex - lineStart
    const end = Math.min(lineContent.length - 1, start + visibleLen - 1)
    if (start >= 0 && start <= end && lineContent.length > 0) {
      matches.push({
        relativePath,
        fileName,
        lineNumber,
        lineContent,
        matchRanges: [[start, end]],
      })
    }
  }
  return matches
}

function createMatcher(
  query: string,
  opts: WorkspaceGrepOpts
): ((content: string, relativePath: string, deadline: number) => FffGrepMatch[]) | null {
  const smartCase = opts.smartCase ?? true
  const flags = smartCase && query === query.toLowerCase() ? 'gi' : 'g'
  const isRegex = opts.mode === 'regex'
  const pattern = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const limit = Math.max(1, opts.maxMatchesPerFile ?? 5)

  let regex: RegExp
  try {
    regex = new RegExp(pattern, flags)
  } catch {
    return null
  }

  if (isRegex) {
    const ctx = vm.createContext(
      Object.assign(Object.create(null), { pattern, flags, content: '', limit })
    )
    return (content: string, relativePath: string, deadline: number): FffGrepMatch[] => {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) return []
      ctx.content = content
      try {
        const rawJson: unknown = REGEX_SCAN_SCRIPT.runInContext(ctx, {
          timeout: Math.max(1, Math.min(MAX_REGEX_FILE_MS, remainingMs)),
        })
        const jsonStr = z.string().safeParse(rawJson)
        if (!jsonStr.success) return []
        const parsed = rawRegexMatchesSchema.safeParse(JSON.parse(jsonStr.data))
        return parsed.success ? formatRawMatches(content, relativePath, parsed.data) : []
      } catch {
        return []
      } finally {
        ctx.content = ''
      }
    }
  }

  return (content: string, relativePath: string): FffGrepMatch[] => {
    const raw: RawMatch[] = []
    regex.lastIndex = 0
    while (raw.length < limit) {
      const match = regex.exec(content)
      if (match === null) break
      if (match[0].length > 0) {
        if (leadingLineBreaks(match[0]) < match[0].length) {
          raw.push({ index: match.index, text: match[0] })
        }
      } else {
        if (regex.lastIndex >= content.length) break
        regex.lastIndex += 1
      }
    }
    return formatRawMatches(content, relativePath, raw)
  }
}

const SAFE_READ_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)

async function readTextIfSmallNonBinary(
  fullPath: string,
  realRoot: string
): Promise<string | null> {
  let handle: fs.FileHandle | null = null
  try {
    const lstat = await fs.lstat(fullPath)
    if (!lstat.isFile() || lstat.size === 0 || lstat.size > MAX_FILE_SIZE) return null
    const realFull = await fs.realpath(fullPath)
    if (!isPathInside(realRoot, realFull)) return null

    handle = await fs.open(fullPath, SAFE_READ_FLAGS)
    const stat = await handle.stat()
    const sameFile = stat.isFile() && stat.dev === lstat.dev && stat.ino === lstat.ino
    if (!sameFile || stat.size === 0 || stat.size > MAX_FILE_SIZE) return null

    const probeLen = Math.min(stat.size, BINARY_PROBE_BYTES)
    const probeBuf = Buffer.allocUnsafe(probeLen)
    const { bytesRead } = await handle.read(probeBuf, 0, probeLen, 0)
    if (probeBuf.subarray(0, bytesRead).includes(0)) return null
    if (stat.size <= probeLen) return probeBuf.subarray(0, bytesRead).toString('utf8')

    const restBuf = Buffer.allocUnsafe(stat.size - bytesRead)
    let offset = 0
    while (offset < restBuf.length) {
      const rem = restBuf.length - offset
      const readRes = await handle.read(restBuf, offset, rem, bytesRead + offset)
      if (readRes.bytesRead === 0) break
      offset += readRes.bytesRead
    }
    const fullBuf = Buffer.concat([probeBuf.subarray(0, bytesRead), restBuf.subarray(0, offset)])
    return fullBuf.includes(0) ? null : fullBuf.toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export async function grepLocalWorkspace(
  cwd: string | null,
  query: string,
  opts: WorkspaceGrepOpts = {},
  deps: WorkspaceGrepDeps = {}
): Promise<FffGrepMatch[]> {
  if (!cwd || !query.trim()) return []
  const budgetMs = opts.timeBudgetMs ?? 3_000
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) return []

  const matcher = createMatcher(query, opts)
  if (!matcher) return []

  const rootDir = path.resolve(cwd)
  const realRoot = await fs.realpath(rootDir).catch(() => null)
  if (!realRoot) return []
  const startedAt = Date.now()
  const deadline = startedAt + budgetMs
  // Reserve at least half the time budget for reading & matching so listing cannot starve grep.
  const listTimeoutMs = Math.max(1, Math.floor(budgetMs / 4))
  const walkDeadline = startedAt + Math.max(1, Math.floor(budgetMs / 2))
  const listFn = deps.listFiles ?? ((dir, timeoutMs) => listLocalPiEnvFiles(dir, { timeoutMs }))
  const piEnvFiles = await listFn(rootDir, listTimeoutMs).catch(() => null)
  if (Date.now() >= deadline) return []

  const rawFiles =
    piEnvFiles !== null ? piEnvFiles : await walkWorkspaceFilesAsync(rootDir, walkDeadline)
  const files = rawFiles.filter((relPath) => !hasSkippedSegment(relPath))

  const results: FffGrepMatch[] = []
  for (let i = 0; i < files.length; i += READ_BATCH_SIZE) {
    if (Date.now() >= deadline) break
    const batch = files.slice(i, i + READ_BATCH_SIZE)
    const loaded = await Promise.all(
      batch.map(async (relPath) => {
        if (Date.now() >= deadline) return null
        const fullPath = resolveContainedPath(rootDir, relPath)
        if (!fullPath || isHardBlocked(fullPath)) return null
        const content = await readTextIfSmallNonBinary(fullPath, realRoot)
        return content === null ? null : { relPath, content }
      })
    )
    for (const item of loaded) {
      if (!item) continue
      const matchStart = Date.now()
      if (matchStart >= deadline) break
      const hits = matcher(item.content, item.relPath, deadline)
      if (hits.length > 0) results.push(...hits)
      if (opts.mode === 'regex' && Date.now() - matchStart >= 16) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
  }
  return results
}
