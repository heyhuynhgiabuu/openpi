import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { buildMemoryHeadingIndex, sliceUtf8Safe } from './memoryIndex'

/**
 * Pure filesystem discovery for `AGENTS.md` / `CLAUDE.md` context files.
 *
 * Matches Pi's precedence: global `~/.pi/agent/AGENTS.md` (fallback `CLAUDE.md`),
 * followed by ancestors from filesystem root down to `workspacePath` (so closer
 * project instructions appear later in the prompt). Project/ancestor files are
 * only loaded when `projectTrusted === true`.
 */

const CONTEXT_FILENAMES = ['AGENTS.md', 'CLAUDE.md'] as const
const MEMORY_FILENAME = 'MEMORY.md'

/** Bounded index caps for curated `MEMORY.md` files to prevent system prompt bloat. */
export const MAX_MEMORY_LINES = 200
export const MAX_INLINE_MEMORY_BYTES = 4 * 1024
export const MAX_MEMORY_BYTES = 8 * 1024
export const MAX_TOTAL_MEMORY_BYTES = 12 * 1024

export interface DurableContextFile {
  path: string
  content: string
  scope: 'global' | 'project'
}

export interface DurableMemoryFile {
  path: string
  content: string
  scope: 'global' | 'project'
  truncated: boolean
}

function canonicalKey(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

function findContextFileInDir(dir: string): string | undefined {
  for (const name of CONTEXT_FILENAMES) {
    const candidate = path.join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function readContextFile(
  filePath: string,
  scope: 'global' | 'project',
  seen: Set<string>
): DurableContextFile | undefined {
  const key = canonicalKey(filePath)
  if (seen.has(key)) return undefined
  seen.add(key)
  try {
    const content = readFileSync(filePath, 'utf-8').trim()
    if (!content) return undefined
    return { path: filePath, content, scope }
  } catch {
    return undefined
  }
}

function ancestorDirs(targetDir: string): string[] {
  const chain: string[] = []
  let current = path.resolve(targetDir)
  while (true) {
    chain.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  chain.reverse()
  return chain
}

export function discoverContextFiles(options: {
  userAgentDir?: string
  workspacePath?: string | null
  projectTrusted?: boolean
}): DurableContextFile[] {
  const files: DurableContextFile[] = []
  const seen = new Set<string>()

  if (options.userAgentDir) {
    const globalCandidate = findContextFileInDir(options.userAgentDir)
    if (globalCandidate) {
      const entry = readContextFile(globalCandidate, 'global', seen)
      if (entry) files.push(entry)
    }
  }

  if (options.projectTrusted === true && options.workspacePath) {
    for (const dir of ancestorDirs(options.workspacePath)) {
      const candidate = findContextFileInDir(dir)
      if (!candidate) continue
      const entry = readContextFile(candidate, 'project', seen)
      if (entry) files.push(entry)
    }
  }

  return files
}

function readBoundedMemoryFile(
  filePath: string,
  scope: 'global' | 'project',
  seen: Set<string>,
  maxLines: number,
  maxBytes: number,
  inlineMaxBytes: number
): DurableMemoryFile | undefined {
  if (!existsSync(filePath)) return undefined
  const key = canonicalKey(filePath)
  if (seen.has(key)) return undefined
  seen.add(key)
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf-8').trim()
  } catch {
    return undefined
  }
  if (!raw) return undefined

  let truncated = false
  let indexed = false
  let source = raw
  if (Buffer.byteLength(raw, 'utf-8') > inlineMaxBytes) {
    const headingIndex = buildMemoryHeadingIndex(raw)
    if (headingIndex !== null) {
      source = headingIndex
      truncated = true
      indexed = true
    }
  }

  let sliced = false
  let lines = source.split(/\r?\n/)
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines)
    truncated = true
    sliced = true
  }
  let text = lines.join('\n')
  if (Buffer.byteLength(text, 'utf-8') > maxBytes) {
    text = sliceUtf8Safe(text, maxBytes)
    truncated = true
    sliced = true
  }
  if (sliced && !indexed) {
    text = `${text}\n\n[... truncated MEMORY.md to bounded index ...]`
  } else if (sliced && indexed) {
    text = `${text}\n\n[... truncated MEMORY.md index ...]`
  }
  return { path: filePath, content: text, scope, truncated }
}

/**
 * Discover curated user and (trusted) project `MEMORY.md` files as a bounded index.
 * Project `.pi/MEMORY.md` is loaded ONLY when `projectTrusted === true`.
 */
export function discoverMemoryFiles(options: {
  userAgentDir?: string
  homeDir?: string
  workspacePath?: string | null
  projectTrusted?: boolean
  maxLines?: number
  maxBytes?: number
  maxTotalBytes?: number
  inlineMaxBytes?: number
}): DurableMemoryFile[] {
  const maxLines = options.maxLines ?? MAX_MEMORY_LINES
  const maxBytes = options.maxBytes ?? MAX_MEMORY_BYTES
  const inlineMaxBytes = options.inlineMaxBytes ?? MAX_INLINE_MEMORY_BYTES
  let remainingBytes = options.maxTotalBytes ?? MAX_TOTAL_MEMORY_BYTES
  const files: DurableMemoryFile[] = []
  const seen = new Set<string>()

  const pushIfBudget = (candidate: string, scope: 'global' | 'project'): void => {
    if (remainingBytes <= 0) return
    const entry = readBoundedMemoryFile(
      candidate,
      scope,
      seen,
      maxLines,
      Math.min(maxBytes, remainingBytes),
      inlineMaxBytes
    )
    if (!entry) return
    remainingBytes -= Buffer.byteLength(entry.content, 'utf-8')
    files.push(entry)
  }

  const userCandidates: string[] = []
  if (options.homeDir) {
    userCandidates.push(path.join(options.homeDir, '.pi', MEMORY_FILENAME))
  } else if (options.userAgentDir && path.basename(options.userAgentDir) === 'agent') {
    userCandidates.push(path.join(path.dirname(options.userAgentDir), MEMORY_FILENAME))
  }
  if (options.userAgentDir) {
    userCandidates.push(path.join(options.userAgentDir, MEMORY_FILENAME))
  }
  for (const candidate of userCandidates) pushIfBudget(candidate, 'global')

  if (options.projectTrusted === true && options.workspacePath) {
    pushIfBudget(path.join(options.workspacePath, '.pi', MEMORY_FILENAME), 'project')
  }

  return files
}
