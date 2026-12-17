import { BookOpen, Code2, FolderOpen, PanelRight, Save, Search } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import { FileIcon } from '../lib/fileIcons'
import { isMacPlatform, revealInFileManagerLabel } from '../lib/shortcutFormat'
import type { ViewMode } from './FilePreviewBody'

export interface FilePreviewToolbarProps {
  workspaceName: string
  relativePath: string
  filename: string
  truncated: boolean
  readOnly?: boolean
  isImage: boolean
  isMarkdown: boolean
  isHtml?: boolean
  isDirty: boolean
  saveStatus: 'idle' | 'saved' | 'error'
  formatOnSave: boolean
  mode: ViewMode
  saving: boolean
  truncatedFile: boolean
  content: string | null
  loading: boolean
  fileRailOpen?: boolean
  onToggleFileRail?: () => void
  onFormatOnSaveToggle: () => void
  onOpenFind: () => void
  onReveal?: () => void
  onSave: () => void
  onSetMode: (mode: ViewMode) => void
  onToggleSplit: () => void
  onClose: () => void
}

export function FilePreviewToolbar(props: FilePreviewToolbarProps) {
  const canSplit = createMemo(() => Boolean(props.isMarkdown || props.isHtml))
  return (
    <div class="fv-topbar">
      <div class="fv-topbar-identity">
        <span class="fv-breadcrumb" title={props.relativePath}>
          <span class="fv-topbar-parent">{props.workspaceName}</span>
          <span class="fv-topbar-sep">›</span>
          <FileIcon name={props.filename} size={13} />
          <span class="fv-topbar-filename">{props.relativePath}</span>
        </span>
        <Show when={props.readOnly}>
          <span class="fv-topbar-badge">SSH · Read-only</span>
        </Show>
        <Show when={props.truncated}>
          <span class="fv-topbar-badge">Truncated</span>
        </Show>
        <Show when={!props.truncated}>
          <Show when={props.isDirty}>
            <span class="fv-topbar-badge fv-topbar-badge--dirty">Unsaved</span>
          </Show>
          <Show when={props.saveStatus === 'saved'}>
            <span class="fv-topbar-badge">Saved</span>
          </Show>
        </Show>
        <Show when={props.saveStatus === 'error'}>
          <span class="fv-topbar-badge fv-topbar-badge--error">Error saving</span>
        </Show>
      </div>

      <div class="fv-topbar-actions">
        <Show when={!props.isImage}>
          <div class="fv-mode-switch" role="tablist" aria-label="File view mode">
            <button
              type="button"
              role="tab"
              aria-selected={props.mode === 'preview' ? 'true' : 'false'}
              class={`fv-mode-btn${props.mode === 'preview' ? ' is-active' : ''}`}
              onClick={() => props.onSetMode('preview')}
            >
              Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={props.mode === 'edit' ? 'true' : 'false'}
              class={`fv-mode-btn${props.mode === 'edit' ? ' is-active' : ''}`}
              onClick={() => props.onSetMode('edit')}
            >
              Raw
            </button>
          </div>
        </Show>

        <Show when={canSplit()}>
          <button
            type="button"
            class={`fv-tb-btn${props.mode === 'split' ? ' fv-tb-btn--active' : ''}`}
            title={props.mode === 'split' ? 'Close side preview' : 'Open side-by-side split'}
            onClick={props.onToggleSplit}
            disabled={!props.isImage && props.content === null && !props.loading}
          >
            <BookOpen size={14} strokeWidth={1.8} />
          </button>
        </Show>

        <Show when={!props.isImage}>
          <button
            type="button"
            class="fv-tb-btn"
            title={`Find (${isMacPlatform() ? '⌘F' : 'Ctrl+F'})`}
            onClick={() => props.onOpenFind()}
          >
            <Search size={14} strokeWidth={1.8} />
          </button>
        </Show>

        <Show when={!props.readOnly && props.onReveal}>
          <button
            type="button"
            class="fv-tb-btn"
            title={revealInFileManagerLabel()}
            aria-label={revealInFileManagerLabel()}
            onClick={() => props.onReveal?.()}
          >
            <FolderOpen size={14} strokeWidth={1.8} />
          </button>
        </Show>

        <Show when={!props.isImage && !props.readOnly && props.mode !== 'preview'}>
          <span class="fv-tb-divider" />
          <button
            type="button"
            class={`fv-tb-btn${props.formatOnSave ? ' fv-tb-btn--active' : ''}`}
            title={
              props.formatOnSave
                ? `Format on save enabled (${isMacPlatform() ? '⌘⇧F' : 'Ctrl+Shift+F'})`
                : 'Format on save disabled'
            }
            onClick={() => props.onFormatOnSaveToggle()}
          >
            <Code2 size={14} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            class={`fv-tb-btn${props.isDirty ? ' fv-tb-btn--dirty' : ''}`}
            title={
              props.truncatedFile
                ? 'Cannot save truncated file'
                : `Save (${isMacPlatform() ? '⌘S' : 'Ctrl+S'})`
            }
            onClick={() => void props.onSave()}
            disabled={!props.isDirty || props.saving || props.truncatedFile}
          >
            <Save size={14} strokeWidth={1.8} />
          </button>
        </Show>

        <Show when={props.onToggleFileRail}>
          {(onToggle) => (
            <>
              <span class="fv-tb-divider" />
              <button
                type="button"
                class={`fv-tb-btn${props.fileRailOpen ? ' fv-tb-btn--active' : ''}`}
                title={
                  props.fileRailOpen ? 'Hide workspace files rail' : 'Show workspace files rail'
                }
                aria-label="Toggle workspace files rail"
                aria-pressed={props.fileRailOpen ? 'true' : 'false'}
                onClick={() => onToggle()()}
              >
                <PanelRight size={14} strokeWidth={1.8} />
              </button>
            </>
          )}
        </Show>
      </div>
    </div>
  )
}
