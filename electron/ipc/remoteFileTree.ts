import type { FileTreeNode, FileTreeResult } from '../../src/lib/ipc'
import { IGNORED_DIRS, MAX_FILE_TREE_DEPTH, MAX_FILE_TREE_NODES } from '../git/gitFileTree'

export interface RemoteFileListingEntry {
  path: string
  kind: string
}

interface MutableDirNode {
  name: string
  path: string
  isDir: true
  childrenMap: Map<string, MutableDirNode | FileTreeNode>
}

function sortTreeNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

function finalizeChildren(map: Map<string, MutableDirNode | FileTreeNode>): FileTreeNode[] {
  const out: FileTreeNode[] = []
  for (const item of map.values()) {
    if ('childrenMap' in item) {
      out.push({
        name: item.name,
        path: item.path,
        isDir: true,
        children: finalizeChildren(item.childrenMap),
      })
    } else {
      out.push(item)
    }
  }
  return sortTreeNodes(out)
}

/**
 * Convert flat POSIX-separated listing entries (e.g. from `ExecutionEnv.listFiles`) into a
 * sorted, depth- and node-bounded `FileTreeResult` matching local `getFileTree` semantics.
 */
export function buildFileTreeFromListing(
  rootName: string,
  entries: readonly RemoteFileListingEntry[],
  maxDepth = MAX_FILE_TREE_DEPTH,
  maxNodes = MAX_FILE_TREE_NODES
): FileTreeResult {
  const rootMap = new Map<string, MutableDirNode | FileTreeNode>()
  let count = 0

  for (const entry of entries) {
    if (count >= maxNodes) break
    const normalized = entry.path.replace(/^\/+|\/+$/g, '')
    if (!normalized) continue
    const segments = normalized.split('/').filter(Boolean)
    if (segments.length === 0 || segments.length > maxDepth) continue
    if (segments.some((seg) => seg === '.' || seg === '..' || IGNORED_DIRS.has(seg))) continue

    let currentMap = rootMap
    let aborted = false
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]
      const segPath = segments.slice(0, i + 1).join('/')
      const existing = currentMap.get(seg)
      if (existing && 'childrenMap' in existing) {
        currentMap = existing.childrenMap
        continue
      }
      if (existing) {
        aborted = true
        break
      }
      if (count >= maxNodes) {
        aborted = true
        break
      }
      const dirNode: MutableDirNode = {
        name: seg,
        path: segPath,
        isDir: true,
        childrenMap: new Map(),
      }
      currentMap.set(seg, dirNode)
      count += 1
      currentMap = dirNode.childrenMap
    }
    if (aborted || count >= maxNodes) continue

    const leafName = segments[segments.length - 1]
    if (currentMap.has(leafName)) continue
    const leafPath = segments.join('/')
    const isDir = entry.kind === 'directory'
    if (isDir) {
      currentMap.set(leafName, {
        name: leafName,
        path: leafPath,
        isDir: true,
        childrenMap: new Map(),
      })
    } else {
      currentMap.set(leafName, {
        name: leafName,
        path: leafPath,
        isDir: false,
      })
    }
    count += 1
  }

  return {
    rootName,
    children: finalizeChildren(rootMap),
  }
}
