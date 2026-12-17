import { ContextMenu as KContextMenu } from '@kobalte/core/context-menu'
import { MoreHorizontal } from '@/lib/icons'
import { For, Show } from 'solid-js'
import { FileIcon, FolderIcon } from '../../lib/fileIcons'
import type { FileTreeNode } from '../../lib/ipc'
import { revealInFileManagerLabel } from '../../lib/shortcutFormat'

export interface NodeProps {
  node: FileTreeNode
  isLast: boolean
  parentLines: boolean[]
  changedPaths: Set<string>
  expanded: Set<string>
  readOnly?: boolean
  onToggle: (path: string) => void
  onFileClick?: (relPath: string) => void
  onDelete?: (node: FileTreeNode) => void
  onRename?: (node: FileTreeNode) => void
  onCopy?: (node: FileTreeNode) => void
  onReveal?: (node: FileTreeNode) => void
  onContextMenu?: (e: MouseEvent, node: FileTreeNode) => void
  renamingPath: () => string | null
  renamingDraft: () => string
  setRenamingDraft: (s: string) => void
  startRename: (node: FileTreeNode) => void
  commitRename: () => void
  cancelRename: () => void
  onRenameKeyDown?: (e: KeyboardEvent) => void
  onRenameInputRef?: (el: HTMLInputElement | null) => void
  selectedPath?: string | null
}

function changeTypeClass(ct: string | undefined): string {
  switch (ct) {
    case 'A':
      return ' is-added'
    case 'M':
      return ' is-modified'
    case 'D':
      return ' is-deleted'
    case 'R':
      return ' is-renamed'
    default:
      return ''
  }
}

function NodeName(props: NodeProps, changeType: () => string | undefined) {
  if (props.renamingPath() === props.node.path) {
    return (
      <input
        ref={props.onRenameInputRef}
        class="ftree-rename-input"
        value={props.renamingDraft()}
        onInput={(e) => props.setRenamingDraft((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={props.onRenameKeyDown}
        onBlur={props.commitRename}
        onClick={(e) => e.stopPropagation()}
        onDblClick={(e) => e.stopPropagation()}
      />
    )
  }
  return (
    <span class={`ftree-name${changeType() ? ` is-changed${changeTypeClass(changeType())}` : ''}`}>
      {props.node.name}
    </span>
  )
}

function NodeContextMenu(props: {
  node: FileTreeNode
  startRename: (node: FileTreeNode) => void
  onCopy?: (node: FileTreeNode) => void
  onReveal?: (node: FileTreeNode) => void
  onDelete?: (node: FileTreeNode) => void
}) {
  return (
    <KContextMenu.Portal>
      <KContextMenu.Content class="ftree-context-menu">
        <KContextMenu.Item
          class="ftree-context-menu__item"
          onSelect={() => props.startRename?.(props.node)}
        >
          Rename
          <span class="ftree-context-menu__shortcut">F2</span>
        </KContextMenu.Item>
        <KContextMenu.Item
          class="ftree-context-menu__item"
          onSelect={() => props.onCopy?.(props.node)}
        >
          Copy
          <span class="ftree-context-menu__shortcut">Ctrl/Cmd+C</span>
        </KContextMenu.Item>
        <Show when={props.onReveal}>
          <KContextMenu.Item
            class="ftree-context-menu__item"
            onSelect={() => props.onReveal?.(props.node)}
          >
            {revealInFileManagerLabel()}
          </KContextMenu.Item>
        </Show>
        <KContextMenu.Separator class="ftree-context-menu__separator" />
        <KContextMenu.Item
          class="ftree-context-menu__item ftree-context-menu__item--danger"
          onSelect={() => props.onDelete?.(props.node)}
        >
          Move to Trash
          <span class="ftree-context-menu__shortcut">Del</span>
        </KContextMenu.Item>
      </KContextMenu.Content>
    </KContextMenu.Portal>
  )
}

export function TreeNode(props: NodeProps) {
  const isExpanded = () => props.expanded.has(props.node.path)
  const isChanged = () => !!props.node.changeType
  const isSelected = () => !props.node.isDir && props.selectedPath === props.node.path

  return (
    <Show
      when={props.node.isDir}
      fallback={
        <KContextMenu>
          <div
            class={`ftree-item${isChanged() ? ` is-changed${changeTypeClass(props.node.changeType)}` : ''}${isSelected() ? ' is-selected' : ''}`}
            style={{ '--indent': `${props.parentLines.length * 16 + 8}px` }}
          >
            <KContextMenu.Trigger
              as="button"
              type="button"
              class="ftree-row ftree-file"
              data-ftree-path={props.node.path}
              title={props.node.path}
              onClick={() => {
                props.onFileClick?.(props.node.path)
              }}
              onDblClick={() => {
                if (!props.readOnly) props.startRename(props.node)
              }}
            >
              <FileIcon name={props.node.name} size={15} />
              {NodeName(props, () => props.node.changeType)}
              <Show when={props.node.changeType}>
                <span class={`ftree-badge ftree-badge-${props.node.changeType}`}>
                  {props.node.changeType}
                </span>
              </Show>
            </KContextMenu.Trigger>
            <Show when={!props.readOnly}>
              <button
                type="button"
                class="ftree-more-btn"
                title="More actions"
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontal size={13} strokeWidth={1.8} />
              </button>
            </Show>
          </div>
          <Show when={!props.readOnly}>
            <NodeContextMenu
              node={props.node}
              startRename={props.startRename}
              onCopy={props.onCopy}
              onReveal={props.onReveal}
              onDelete={props.onDelete}
            />
          </Show>
        </KContextMenu>
      }
    >
      <KContextMenu>
        <div
          class={`ftree-item${isChanged() ? ` is-changed${changeTypeClass(props.node.changeType)}` : ''}`}
          style={{ '--indent': `${props.parentLines.length * 16 + 8}px` }}
        >
          <KContextMenu.Trigger
            as="button"
            type="button"
            class="ftree-row ftree-dir"
            data-ftree-path={props.node.path}
            onClick={() => {
              props.onToggle(props.node.path)
            }}
            title={props.node.path}
          >
            <Show when={(props.node.children?.length ?? 0) > 0}>
              <span class={`ftree-chevron${isExpanded() ? ' is-expanded' : ''}`} aria-hidden="true">
                ▸
              </span>
            </Show>
            <FolderIcon name={props.node.name} size={15} open={isExpanded()} />
            <span
              class={`ftree-name${isChanged() ? ` is-changed${changeTypeClass(props.node.changeType)}` : ''}`}
            >
              {props.node.name}
            </span>
            <Show when={props.node.changeType}>
              <span class={`ftree-badge ftree-badge-${props.node.changeType}`}>
                {props.node.changeType}
              </span>
            </Show>
          </KContextMenu.Trigger>
          <Show when={!props.readOnly}>
            <button
              type="button"
              class="ftree-more-btn"
              title="More actions"
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal size={13} strokeWidth={1.8} />
            </button>
          </Show>
        </div>
        <Show when={!props.readOnly}>
          <NodeContextMenu
            node={props.node}
            startRename={props.startRename}
            onCopy={props.onCopy}
            onReveal={props.onReveal}
            onDelete={props.onDelete}
          />
        </Show>
      </KContextMenu>
      <Show when={isExpanded()}>
        <For each={props.node.children ?? []}>
          {(child, idx) => {
            const childParentLines = [...props.parentLines, !props.isLast]
            const isLastChild = idx() === (props.node.children?.length ?? 0) - 1
            return (
              <TreeNode
                node={child}
                isLast={isLastChild}
                parentLines={childParentLines}
                changedPaths={props.changedPaths}
                expanded={props.expanded}
                readOnly={props.readOnly}
                onToggle={props.onToggle}
                onFileClick={props.onFileClick}
                onDelete={props.onDelete}
                onRename={props.onRename}
                onCopy={props.onCopy}
                onReveal={props.onReveal}
                onContextMenu={props.onContextMenu}
                renamingPath={props.renamingPath}
                renamingDraft={props.renamingDraft}
                setRenamingDraft={props.setRenamingDraft}
                startRename={props.startRename}
                commitRename={props.commitRename}
                cancelRename={props.cancelRename}
                onRenameKeyDown={props.onRenameKeyDown}
                onRenameInputRef={props.onRenameInputRef}
                selectedPath={props.selectedPath}
              />
            )
          }}
        </For>
      </Show>
    </Show>
  )
}
