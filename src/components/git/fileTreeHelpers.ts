import type { FileTreeNode, FileTreeResult } from '../../lib/ipc'

export const IS_MAC_TREE =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')

export function isEditableTreeTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

export function findTreeNode(root: FileTreeResult | null, targetPath: string): FileTreeNode | null {
  if (!root) return null
  const search = (node: FileTreeNode): FileTreeNode | null => {
    if (node.path === targetPath) return node
    for (const child of node.children ?? []) {
      const found = search(child)
      if (found) return found
    }
    return null
  }
  for (const child of root.children) {
    const found = search(child)
    if (found) return found
  }
  return null
}
