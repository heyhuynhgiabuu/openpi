/**
 * FileTree — workspace file browser for the Git panel "Files" tab.
 *
 * OpenCode-style tree: no root row, folder icons, indent guide lines,
 * mono icons by default with full color on hover.
 */

import { createTrackedEffect, createSignal, For, onCleanup, onSettled, Show } from 'solid-js'
import type { FileTreeNode, FileTreeResult } from '../../lib/ipc'
import { TreeNode } from './FileTreeNode'

interface FileTreeProps {
  cwd: string | null
  readOnly?: boolean
  /** False when the tree stays mounted in a hidden tab; suppresses global Delete/F2 shortcuts. */
  active?: boolean
  selectedPath?: string | null
  changedPaths?: Set<string>
  onFileClick?: (relPath: string) => void
  onFileDeleted?: (relPath: string, isDir: boolean) => void
  onFileRenamed?: (oldPath: string, newPath: string) => void
  triggerCollapseAll?: number
}

export function FileTree(props: FileTreeProps) {
  const [tree, setTree] = createSignal<FileTreeResult | null>(null)
  const [isLoading, setIsLoading] = createSignal(false)
  const [loadError, setLoadError] = createSignal<string | null>(null)
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set())
  const [renamingPath, setRenamingPath] = createSignal<string | null>(null)
  const [renamingDraft, setRenamingDraft] = createSignal<string>('')
  const [activeNodePath, setActiveNodePath] = createSignal<string | null>(null)
  let mounted = true
  let requestId = 0

  const startRename = (node: FileTreeNode) => {
    setRenamingPath(node.path)
    setRenamingDraft(node.name)
  }
  const cancelRename = () => {
    setRenamingPath(null)
    setRenamingDraft('')
  }
  const commitRename = async () => {
    const path = renamingPath()
    const draft = renamingDraft().trim()
    cancelRename()
    if (!path) return
    const original = path.split('/').pop() ?? ''
    if (!draft || draft === original) return
    try {
      const newPath = await window.openpi.renameFile(path, draft, props.cwd ?? undefined)
      props.onFileRenamed?.(path, newPath)
      void refreshTree(false)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Could not rename')
    }
  }
  const onRenameKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void commitRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      cancelRename()
    }
  }

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')
  const isEditableTarget = (target: EventTarget | null): boolean => {
    if (!target || !(target instanceof HTMLElement)) return false
    const tag = target.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    if (target.isContentEditable) return true
    return false
  }
  const findNode = (path: string): FileTreeNode | null => {
    const findInTree = (n: FileTreeNode): FileTreeNode | null => {
      if (n.path === path) return n
      for (const child of n.children ?? []) {
        const r = findInTree(child)
        if (r) return r
      }
      return null
    }
    const root = tree()
    if (!root) return null
    for (const child of root.children) {
      const r = findInTree(child)
      if (r) return r
    }
    return null
  }
  let rootRef: HTMLDivElement | undefined
  // Keys act only on the tree row that has focus, never on a selection made earlier.
  const focusedRowPath = (target: EventTarget | null): string | null => {
    if (!(target instanceof HTMLElement) || rootRef?.contains(target) !== true) return null
    return target.closest('[data-ftree-path]')?.getAttribute('data-ftree-path') ?? null
  }
  const handleTreeKeydown = (e: KeyboardEvent) => {
    if (props.active === false || props.readOnly || isEditableTarget(e.target)) return
    const path = focusedRowPath(e.target)
    if (!path) return
    const node = findNode(path)
    if (!node) return
    const cmdOrCtrl = isMac ? e.metaKey : e.ctrlKey
    if (e.key === 'F2' && !e.shiftKey && !cmdOrCtrl && !e.altKey) {
      e.preventDefault()
      startRename(node)
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!e.shiftKey && !cmdOrCtrl && !e.altKey) {
        e.preventDefault()
        void deleteNode(node)
      }
    }
  }
  onSettled(() => {
    window.addEventListener('keydown', handleTreeKeydown)
  })
  onCleanup(() => {
    window.removeEventListener('keydown', handleTreeKeydown)
  })

  const refreshTree = async (resetExpansion = false) => {
    const cwd = props.cwd
    const currentRequest = ++requestId
    if (!cwd) {
      setTree(null)
      setIsLoading(false)
      setLoadError(null)
      return
    }

    setIsLoading(true)
    setLoadError(null)
    const maxAttempts = props.readOnly ? 1 : 5
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const result = await window.openpi.git.getFileTree(cwd)
        if (!mounted || currentRequest !== requestId) return
        if (result) {
          setTree(result)
          setIsLoading(false)
          if (resetExpansion) setExpanded(new Set<string>())
          return
        }
      } catch (error) {
        if (!mounted || currentRequest !== requestId) return
        setTree(null)
        setIsLoading(false)
        setLoadError(error instanceof Error ? error.message : 'Could not load file tree')
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }

    if (!mounted || currentRequest !== requestId) return
    setTree(null)
    setIsLoading(false)
    setLoadError('Could not load file tree')
  }

  onSettled(() => {
    mounted = true
    return () => {
      mounted = false
    }
  })

  createTrackedEffect(() => {
    const trigger = props.triggerCollapseAll
    if (trigger !== undefined && trigger > 0) {
      setExpanded(new Set<string>())
    }
  })

  createTrackedEffect(() => {
    const cwd = props.cwd
    if (!cwd) {
      setTree(null)
      setIsLoading(false)
      setLoadError(null)
      requestId += 1
      return
    }

    void refreshTree(true)
    const unsubscribe = window.openpi.git.onFileTreeChanged(() => {
      void refreshTree(false)
    })
    return unsubscribe
  })

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const deleteNode = async (node: FileTreeNode) => {
    try {
      const result = await window.openpi.deleteFile(node.path, props.cwd ?? undefined)
      if (!result.trashed) return
      props.onFileDeleted?.(node.path, node.isDir)
      void refreshTree(false)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Could not move item to Trash')
    }
  }

  const copyNode = async (node: FileTreeNode) => {
    try {
      await window.openpi.copyFile(node.path, undefined, props.cwd ?? undefined)
      void refreshTree(false)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Could not copy')
    }
  }

  const handleContextMenu = (_event: MouseEvent, _node: FileTreeNode) => {
    // Kobalte <ContextMenu.Trigger> in the row handles the right-click
    // and shows the actual menu; this no-op is left as a prop so callers
    // can still wire their own logic if they want to.
  }

  const changedPaths = () => props.changedPaths ?? new Set<string>()
  return (
    <div
      class="ftree-root"
      ref={(el) => {
        rootRef = el
      }}
    >
      <Show when={props.readOnly}>
        <div class="flex items-center justify-between border-b border-[var(--border)] px-2.5 py-1 text-[11px] opacity-75">
          <span>SSH · Read-only</span>
          <button
            type="button"
            class="cursor-pointer rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
            onClick={() => void refreshTree(false)}
          >
            Refresh
          </button>
        </div>
      </Show>
      <Show
        when={tree()}
        fallback={
          <div class="ftree-empty">
            {props.cwd ? (loadError() ?? (isLoading() ? 'Loading…' : 'No files')) : 'No workspace'}
          </div>
        }
      >
        {(resolvedTree) => (
          <For each={resolvedTree().children}>
            {(child, idx) => (
              <TreeNode
                node={child}
                isLast={idx() === resolvedTree().children.length - 1}
                parentLines={[]}
                changedPaths={changedPaths()}
                expanded={expanded()}
                readOnly={props.readOnly}
                onToggle={toggle}
                onFileClick={props.onFileClick}
                onDelete={deleteNode}
                onRename={startRename}
                onCopy={copyNode}
                onContextMenu={handleContextMenu}
                renamingPath={renamingPath}
                renamingDraft={renamingDraft}
                setRenamingDraft={setRenamingDraft}
                startRename={startRename}
                commitRename={commitRename}
                cancelRename={cancelRename}
                onRenameKeyDown={onRenameKeyDown}
                onRenameInputRef={(el) => {
                  if (el) {
                    el.focus()
                    el.select()
                  }
                }}
                activeNodePath={activeNodePath}
                setActiveNodePath={setActiveNodePath}
                selectedPath={props.selectedPath}
              />
            )}
          </For>
        )}
      </Show>
    </div>
  )
}
