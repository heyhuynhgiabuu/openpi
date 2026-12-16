import { Maximize2, Minimize2, PanelRight, X } from '@/lib/icons'
import { Show } from 'solid-js'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'
import { FileTabBar } from '../FileTabBar'

export interface SidePanelHeaderProps {
  files: string[]
  activeIndex: number
  subagents?: readonly OpenPiSubagentNode[]
  expanded: boolean
  showSubagentRailToggle?: boolean
  subagentRailOpen?: boolean
  onSelect: (idx: number) => void
  onCloseTab: (idx: number) => void
  onNewTab: () => void
  onToggleExpanded: () => void
  onToggleSubagentRail?: () => void
  onCloseSidePanel: () => void
}

export function SidePanelHeader(props: SidePanelHeaderProps) {
  const closeShortcut = formatKeyLabel(KEYBINDING_CONFIG.toggleFileTree.defaultKeys)

  return (
    <div class="main-panel-preview-header">
      <FileTabBar
        files={props.files}
        activeIndex={props.activeIndex}
        subagents={props.subagents}
        onSelect={props.onSelect}
        onClose={props.onCloseTab}
        onNewTab={props.onNewTab}
      />
      <div class="side-panel-header-actions">
        <Show when={props.showSubagentRailToggle && props.onToggleSubagentRail}>
          <button
            type="button"
            class={`side-panel-header-btn${props.subagentRailOpen ? ' is-active' : ''}`}
            aria-label="Toggle subagents list"
            aria-pressed={props.subagentRailOpen ? 'true' : 'false'}
            title="Toggle subagents list"
            onClick={() => props.onToggleSubagentRail?.()}
          >
            <PanelRight size={13} />
          </button>
        </Show>
        <button
          type="button"
          class={`side-panel-header-btn${props.expanded ? ' is-active' : ''}`}
          aria-label={props.expanded ? 'Restore side panel width' : 'Expand side panel'}
          aria-pressed={props.expanded ? 'true' : 'false'}
          title={props.expanded ? 'Restore side panel' : 'Expand side panel'}
          onClick={() => props.onToggleExpanded()}
        >
          {props.expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
        <button
          type="button"
          class="side-panel-header-btn"
          aria-label="Close side panel"
          title={`Close Side Panel (${closeShortcut})`}
          onClick={() => props.onCloseSidePanel()}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  )
}
