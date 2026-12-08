import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

/**
 * Pure filesystem discovery for `AGENTS.md` / `CLAUDE.md` context files.
 *
 * Matches Pi's precedence: global `~/.pi/agent/AGENTS.md` (fallback `CLAUDE.md`),
 * followed by ancestors from filesystem root down to `workspacePath` (so closer
 * project instructions appear later in the prompt). Project/ancestor files are
 * only loaded when `projectTrusted === true`.
 */

const CONTEXT_FILENAMES = ['AGENTS.md', 'CLAUDE.md'] as const

export interface DurableContextFile {
  path: string
  content: string
  scope: 'global' | 'project'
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
