import { House, MonitorCog, PanelLeft, Search } from '@/lib/icons'
import { Show } from 'solid-js'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'
import { NotificationInbox } from '../sidebar/NotificationInbox'

export interface AppRailProps {
  sessionsOpen: boolean
  homescreenOpen: boolean
  attentionCount: number
  onToggleSessions: () => void
  onOpenHome: () => void
  onOpenSearch: () => void
  onSelectSession: (path: string) => void
  onOpenSettings: () => void
}

export function AppRail(props: AppRailProps) {
  const attention = () => Math.max(0, props.attentionCount)

  return (
    <nav class="app-rail" aria-label="Primary">
      <div class="app-rail-group">
        <button
          type="button"
          class="app-rail-btn"
          data-active={props.sessionsOpen ? 'true' : undefined}
          aria-expanded={props.sessionsOpen ? 'true' : 'false'}
          aria-label={attention() > 0 ? `Sessions, ${attention()} need attention` : 'Sessions'}
          title={`Sessions (${formatKeyLabel(KEYBINDING_CONFIG.toggleSidebar.defaultKeys)})`}
          onClick={() => props.onToggleSessions()}
        >
          <PanelLeft size={16} aria-hidden="true" />
          <Show when={attention() > 0}>
            <span class="app-rail-badge app-rail-badge--attention" aria-hidden="true">
              {attention() > 99 ? '99+' : attention()}
            </span>
          </Show>
        </button>

        <button
          type="button"
          class="app-rail-btn"
          data-active={props.homescreenOpen ? 'true' : undefined}
          aria-current={props.homescreenOpen ? 'page' : undefined}
          aria-label="Home"
          title="Home"
          onClick={() => {
            if (!props.homescreenOpen) props.onOpenHome()
          }}
        >
          <House size={16} aria-hidden="true" />
        </button>

        <button
          type="button"
          class="app-rail-btn"
          aria-label="Search"
          title={`Search (${formatKeyLabel(KEYBINDING_CONFIG.openCommandPalette.defaultKeys)})`}
          onClick={() => props.onOpenSearch()}
        >
          <Search size={16} aria-hidden="true" />
        </button>

        <NotificationInbox
          onSelectSession={props.onSelectSession}
          label="Inbox"
          triggerClass="app-rail-btn"
          badgeClass="app-rail-badge app-rail-badge--unread"
          iconSize={16}
          placement="right-start"
        />
      </div>

      <div class="app-rail-group app-rail-group--bottom">
        <button
          type="button"
          class="app-rail-btn"
          aria-label="Settings"
          title={`Settings (${formatKeyLabel(KEYBINDING_CONFIG.openCustomizations.defaultKeys)})`}
          onClick={() => props.onOpenSettings()}
        >
          <MonitorCog size={16} aria-hidden="true" />
        </button>
      </div>
    </nav>
  )
}
