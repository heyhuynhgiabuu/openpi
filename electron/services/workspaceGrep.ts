/**
 * workspaceGrep.ts — Pure async workspace content grep for Electron main.
 *
 * Uses `pi-env` `listFiles` (confined in `electron/pi/durable/fileSearch.ts`) with an async
 * `fs.promises` directory walk fallback, eliminating `@ff-labs/fff-node` / `ffi-rs`.
 */

import { constants as fsConstants, type Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FffGrepMatch } from '../../src/lib/ipc'
import { listLocalPiEnvFiles } from '../pi/durable/fileSearch'
import { WORKSPACE_SEARCH_SKIP_DIRS } from './fffFallback'
import { isPathInside } from './shellEnv'

const MAX_FILE_SIZE = 10_000_000
const BINARY_PROBE_BYTES = 8_192
const READ_BATCH_SIZE = 16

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

function escapeSearchQuery(query: string): string {
  return query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasSkippedSegment(relPath: string): boolean {
  const segments = relPath.split('/')
  for (const seg of segments) {
    if (!seg || seg.startsWith('.') || WORKSPACE_SEARCH_SKIP_DIRS.has(seg)) return true
  }
  return false
}

function resolveContainedPath(rootDir: string, relPath: string): string | null {
  const resolved = path.resolve(rootDir, relPath)
  const rel = path.relative(rootDir, resolved)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  return resolved
}

async function walkWorkspaceFilesAsync(rootDir: string, deadline: number): Promise<string[]> {
  const files: string[] = []
  const stack = ['']

  while (stack.length > 0 && Date.now() < deadline) {
    const relDir = stack.pop() ?? ''
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir
    let entries: Dirent[]
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (Date.now() >= deadline) break
      if (entry.name.startsWith('.') || WORKSPACE_SEARCH_SKIP_DIRS.has(entry.name)) continue
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        stack.push(childRel)
      } else if (entry.isFile()) {
        files.push(childRel)
      }
    }
  }
  return files
}

function createMatcher(
  query: string,
  opts: WorkspaceGrepOpts
): ((content: string, relativePath: string) => FffGrepMatch[]) | null {
  const smartCase = opts.smartCase ?? true
  const flags = smartCase && query === query.toLowerCase() ? 'gi' : 'g'
  const pattern = opts.mode === 'regex' ? query : escapeSearchQuery(query)
  const limit = Math.max(1, opts.maxMatchesPerFile ?? 5)

  let regex: RegExp
  try {
    regex = new RegExp(pattern, flags)
  } catch {
    return null
  }

  return (content: string, relativePath: string): FffGrepMatch[] => {
    const matches: FffGrepMatch[] = []
    regex.lastIndex = 0
    let lineNumber = 1
    let lastScannedOffset = 0
    const fileName = path.basename(relativePath)

    for (let match = regex.exec(content); match !== null && matches.length < limit;) {
      if (match[0].length > 0) {
        let leadingBreaks = 0
        while (
          leadingBreaks < match[0].length &&
          (match[0].charCodeAt(leadingBreaks) === 10 || match[0].charCodeAt(leadingBreaks) === 13)
        ) {
          leadingBreaks += 1
        }
        if (leadingBreaks < match[0].length) {
          const effectiveIndex = match.index + leadingBreaks
          const remaining = match[0].slice(leadingBreaks)
          const innerBreak = remaining.search(/[\r\n]/)
          const visibleLen = innerBreak === -1 ? remaining.length : innerBreak

          for (let i = lastScannedOffset; i < effectiveIndex; i += 1) {
            if (content.charCodeAt(i) === 10) lineNumber += 1
          }
          lastScannedOffset = effectiveIndex

          const lineStart =
            effectiveIndex > 0 ? content.lastIndexOf('\n', effectiveIndex - 1) + 1 : 0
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
      } else {
        regex.lastIndex += 1
      }
      match = regex.exec(content)
    }

    return matches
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
    if (
      !stat.isFile() ||
      stat.dev !== lstat.dev ||
      stat.ino !== lstat.ino ||
      stat.size === 0 ||
      stat.size > MAX_FILE_SIZE
    ) {
      return null
    }

    const probeLen = Math.min(stat.size, BINARY_PROBE_BYTES)
    const probeBuf = Buffer.allocUnsafe(probeLen)
    const { bytesRead } = await handle.read(probeBuf, 0, probeLen, 0)
    if (probeBuf.subarray(0, bytesRead).includes(0)) return null

    if (stat.size <= probeLen) {
      return probeBuf.subarray(0, bytesRead).toString('utf8')
    }
    const restBuf = Buffer.allocUnsafe(stat.size - bytesRead)
    let offset = 0
    while (offset < restBuf.length) {
      const readRes = await handle.read(
        restBuf,
        offset,
        restBuf.length - offset,
        bytesRead + offset
      )
      if (readRes.bytesRead === 0) break
      offset += readRes.bytesRead
    }
    const fullBuf = Buffer.concat([probeBuf.subarray(0, bytesRead), restBuf.subarray(0, offset)])
    if (fullBuf.includes(0)) return null
    return fullBuf.toString('utf8')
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
  if (budgetMs <= 0) return []

  const matcher = createMatcher(query, opts)
  if (!matcher) return []

  const rootDir = path.resolve(cwd)
  const realRoot = await fs.realpath(rootDir).catch(() => null)
  if (!realRoot) return []
  const deadline = Date.now() + budgetMs
  const listFn = deps.listFiles ?? ((dir, timeoutMs) => listLocalPiEnvFiles(dir, { timeoutMs }))
  const piEnvFiles = await listFn(rootDir, Math.max(100, budgetMs)).catch(() => null)
  if (Date.now() >= deadline) return []

  const rawFiles =
    piEnvFiles !== null ? piEnvFiles : await walkWorkspaceFilesAsync(rootDir, deadline)
  const files = rawFiles.filter((relPath) => !hasSkippedSegment(relPath))

  const results: FffGrepMatch[] = []
  for (let i = 0; i < files.length; i += READ_BATCH_SIZE) {
    if (Date.now() >= deadline) break
    const batch = files.slice(i, i + READ_BATCH_SIZE)
    const batchHits = await Promise.all(
      batch.map(async (relPath) => {
        if (Date.now() >= deadline) return []
        const fullPath = resolveContainedPath(rootDir, relPath)
        if (!fullPath) return []
        const content = await readTextIfSmallNonBinary(fullPath, realRoot)
        if (content === null) return []
        return matcher(content, relPath)
      })
    )
    for (const hits of batchHits) {
      if (hits.length > 0) results.push(...hits)
    }
  }
  return results
}
