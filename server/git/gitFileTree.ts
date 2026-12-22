/**
 * gitFileTree.ts — File tree and directory watching.
 * Extracted from gitHost.ts.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { FileTreeNode, FileTreeResult } from '../../src/lib/ipc'

export const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  'out',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.cargo',
  '.turbo',
  '.pnp',
  '.expo',
  'coverage',
  '.cache',
  '.parcel-cache',
])

export const MAX_FILE_TREE_DEPTH = 12
export const MAX_FILE_TREE_NODES = 5000
const FILE_TREE_WATCH_DEBOUNCE_MS = 150

let fileTreeWatcher: fs.FSWatcher | null = null
let fileTreeWatchTimer: ReturnType<typeof setTimeout> | null = null

function pathContainsIgnoredDir(relPath: string): boolean {
  return relPath
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((part) => IGNORED_DIRS.has(part))
}

function shouldIgnoreFileTreeEvent(filename: string | Buffer | null): boolean {
  if (!filename) return false
  return pathContainsIgnoredDir(filename.toString())
}

interface FileTreeQueueItem {
  relPath: string
  depth: number
  target: FileTreeNode[]
}

export function getFileTree(
  cwd: string,
  maxDepth = MAX_FILE_TREE_DEPTH,
  maxNodes = MAX_FILE_TREE_NODES
): FileTreeResult {
  const rootChildren: FileTreeNode[] = []
  const rootName = path.basename(cwd) || cwd
  if (maxDepth <= 0 || maxNodes <= 0) return { rootName, children: rootChildren }

  let remaining = maxNodes
  const queue: FileTreeQueueItem[] = [{ relPath: '', depth: 0, target: rootChildren }]
  let head = 0

  while (head < queue.length && remaining > 0) {
    const current = queue[head++]
    if (!current || current.depth >= maxDepth) continue
    const fullPath = current.relPath ? path.join(cwd, current.relPath) : cwd
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(fullPath, { withFileTypes: true })
    } catch {
      continue
    }

    const sorted = entries
      .filter((e) => !(e.isDirectory() && IGNORED_DIRS.has(e.name)))
      .sort((a, b) => {
        const aDir = a.isDirectory()
        const bDir = b.isDirectory()
        if (aDir !== bDir) return aDir ? -1 : 1
        return a.name.localeCompare(b.name)
      })

    for (const entry of sorted) {
      if (remaining <= 0) break
      const childRel = current.relPath ? `${current.relPath}/${entry.name}` : entry.name
      remaining--

      if (entry.isDirectory()) {
        const children: FileTreeNode[] = []
        current.target.push({ name: entry.name, path: childRel, isDir: true, children })
        if (current.depth + 1 < maxDepth) {
          queue.push({ relPath: childRel, depth: current.depth + 1, target: children })
        }
      } else {
        current.target.push({ name: entry.name, path: childRel, isDir: false })
      }
    }
  }

  return { rootName, children: rootChildren }
}

export function startFileTreeWatch(cwd: string, onChange: () => void): void {
  stopFileTreeWatch()
  const handleEvent = (_eventType: string, filename: string | Buffer | null) => {
    if (shouldIgnoreFileTreeEvent(filename)) return
    if (fileTreeWatchTimer) clearTimeout(fileTreeWatchTimer)
    fileTreeWatchTimer = setTimeout(onChange, FILE_TREE_WATCH_DEBOUNCE_MS)
  }
  try {
    fileTreeWatcher = fs.watch(cwd, { recursive: true }, handleEvent)
  } catch {
    try {
      fileTreeWatcher = fs.watch(cwd, handleEvent)
    } catch {
      fileTreeWatcher = null
    }
  }
  fileTreeWatcher?.on('error', () => stopFileTreeWatch())
}

export function stopFileTreeWatch(): void {
  if (fileTreeWatchTimer) {
    clearTimeout(fileTreeWatchTimer)
    fileTreeWatchTimer = null
  }
  if (fileTreeWatcher) {
    fileTreeWatcher.close()
    fileTreeWatcher = null
  }
}

/** Enrich a file tree with git status changeType markers. */
export function enrichTree(tree: FileTreeResult, statusMap: Map<string, string>): FileTreeResult {
  return {
    ...tree,
    children: tree.children.map((child) => enrichNode(child, statusMap)),
  }
}

function toFileTreeChangeType(status: string | undefined): FileTreeNode['changeType'] {
  switch (status) {
    case 'M':
    case 'A':
    case 'D':
    case 'R':
      return status
    case '?':
      return 'A'
    default:
      return undefined
  }
}

function enrichNode(node: FileTreeNode, statusMap: Map<string, string>): FileTreeNode {
  const changeType = toFileTreeChangeType(statusMap.get(node.path))
  return {
    ...node,
    changeType,
    children: node.children?.map((child) => enrichNode(child, statusMap)),
  }
}
