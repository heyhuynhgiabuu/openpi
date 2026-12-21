import { MonitorCog, PanelLeft, Search } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'
import { NotificationInbox } from '../sidebar/NotificationInbox'

export interface AppRailProps {
  sessionsOpen: boolean
  attentionCount: number
  onToggleSessions: () => void
  onOpenSearch: () => void
  onSelectSession: (path: string) => void
  onOpenSettings: () => void
}

const MOBILE_MEDIA_QUERY = '(max-width: 768px)'

export function AppRail(props: AppRailProps) {
  const attention = () => Math.max(0, props.attentionCount)
  const isMobile = useMediaQuery(MOBILE_MEDIA_QUERY)
  const inboxPlacement = createMemo<'top' | 'right-start'>(() =>
    isMobile() ? 'top' : 'right-start'
  )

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
          placement={inboxPlacement()}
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
