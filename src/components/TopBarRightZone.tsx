import { LayoutList, MonitorCog, PanelRight, Terminal } from '@/lib/icons'
import { Show } from 'solid-js'
import { formatKeyLabel } from '../lib/keybindings'
import { KEYBINDING_CONFIG } from '../lib/keybindingConfig'
import { isMacPlatform } from '../lib/shortcutFormat'
import { TopBarMoreMenu } from './TopBarMoreMenu'

export interface TopBarRightZoneProps {
  sessionName: string
  activeSessionPath: string | null
  workspacePath: string
  isPinnedSession: boolean
  onRename: () => void
  onTogglePinSession?: () => void
  onArchiveSession?: () => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  terminalOpen?: boolean
  onToggleTerminal?: () => void
  overviewOpen?: boolean
  onToggleOverview?: () => void
  rightPanelOpen?: boolean
  onToggleRightPanel?: () => void
  onOpenSettings: () => void
}

export function TopBarRightZone(props: TopBarRightZoneProps) {
  return (
    <div class="topbar-right-zone">
      <TopBarMoreMenu
        sessionName={props.sessionName}
        sessionPath={props.activeSessionPath}
        workspacePath={props.workspacePath}
        isPinned={props.isPinnedSession}
        onRename={props.onRename}
        onTogglePin={props.onTogglePinSession}
        onArchive={props.onArchiveSession}
        onNewSession={props.onNewSession}
        onNewWorktreeSession={props.onNewWorktreeSession}
      />
      <Show when={props.onToggleTerminal}>
        {(onToggle) => (
          <button
            type="button"
            class={`topbar-icon-btn no-drag${props.terminalOpen ? ' is-active' : ''}`}
            onClick={() => onToggle()()}
            title={`Toggle Terminal (${isMacPlatform() ? '⇧⌘X' : 'Ctrl+Shift+X'})`}
            aria-label="Toggle Terminal"
            aria-pressed={props.terminalOpen ? 'true' : 'false'}
          >
            <Terminal size={15} />
          </button>
        )}
      </Show>
      <Show when={props.onToggleOverview}>
        {(onToggle) => (
          <button
            type="button"
            class={`topbar-icon-btn no-drag${props.overviewOpen ? ' is-active' : ''}`}
            onClick={() => onToggle()()}
            title={`Toggle Overview Panel (${formatKeyLabel(KEYBINDING_CONFIG.toggleOverviewPanel.defaultKeys)})`}
            aria-label="Toggle Overview Panel"
            aria-pressed={props.overviewOpen ? 'true' : 'false'}
          >
            <LayoutList size={15} />
          </button>
        )}
      </Show>
      <Show when={props.onToggleRightPanel}>
        {(onToggle) => (
          <button
            type="button"
            class={`topbar-icon-btn no-drag${props.rightPanelOpen ? ' is-active' : ''}`}
            onClick={() => onToggle()()}
            title={`Toggle Side Panel (${formatKeyLabel(KEYBINDING_CONFIG.toggleFileTree.defaultKeys)})`}
            aria-label="Toggle Side Panel"
            aria-pressed={props.rightPanelOpen ? 'true' : 'false'}
          >
            <PanelRight size={15} />
          </button>
        )}
      </Show>
      <button
        type="button"
        class="topbar-icon-btn no-drag"
        onClick={props.onOpenSettings}
        title="Customize OpenPi"
        aria-label="Customize OpenPi"
      >
        <MonitorCog size={15} />
      </button>
    </div>
  )
}
