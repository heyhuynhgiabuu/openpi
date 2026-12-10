import { FolderOpen, PanelRight, Search } from '@/lib/icons'
import { isMacPlatform } from '../../lib/shortcutFormat'

export interface FilesEmptyPaneProps {
  workspaceName: string
  fileRailOpen: boolean
  onToggleFileRail: () => void
  onRequestFileSearch: () => void
}

export function FilesEmptyPane(props: FilesEmptyPaneProps) {
  const quickOpenHint = isMacPlatform() ? '⌘P' : 'Ctrl+P'

  return (
    <section class="side-panel-files-pane" aria-label="Workspace files">
      <div class="fv-topbar">
        <div class="fv-topbar-identity">
          <span class="fv-breadcrumb">
            <span class="fv-topbar-parent">{props.workspaceName}</span>
            <span class="fv-topbar-sep">›</span>
            <FolderOpen size={13} />
            <span class="fv-topbar-filename">Files</span>
          </span>
        </div>
        <div class="fv-topbar-actions">
          <button
            type="button"
            class={`fv-tb-btn${props.fileRailOpen ? ' fv-tb-btn--active' : ''}`}
            title={props.fileRailOpen ? 'Hide workspace files rail' : 'Show workspace files rail'}
            aria-label="Toggle workspace files rail"
            aria-pressed={props.fileRailOpen ? 'true' : 'false'}
            onClick={() => props.onToggleFileRail()}
          >
            <PanelRight size={14} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      <div class="side-panel-files-empty">
        <FolderOpen size={24} class="side-panel-files-empty-icon" />
        <p class="side-panel-files-empty-title">Select a file from Workspace</p>
        <p class="side-panel-files-empty-sub">
          Browse files in the right rail or quick-open with {quickOpenHint}.
        </p>
        <button
          type="button"
          class="side-panel-files-empty-btn"
          onClick={() => props.onRequestFileSearch()}
        >
          <Search size={13} />
          <span>Quick open file ({quickOpenHint})</span>
        </button>
      </div>
    </section>
  )
}
