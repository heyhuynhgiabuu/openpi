import { LogOut, Shield } from '@/lib/icons'
import { For, Show } from 'solid-js'
import { useConversationPermission } from '../../hooks/useConversationPermission'
import { runtimeCapabilities, triggerWebUnpair } from '../../lib/daemon/runtimeCapabilities'
import { PERMISSION_MODE_LIST } from '../../lib/permissionTypes'
import { MobileSheet } from './MobileSheet'

export interface MobileSettingsSheetProps {
  open: boolean
  onClose: () => void
  sessionKey: string | null
  cwd: string | null
  appVersionLabel: string | null
}

/**
 * Minimal mobile settings sheet (replaces the 11-tab desktop SettingsModal on <= 768px):
 * daemon connection status, quick permission mode, and Sign out / Unpair.
 */
export function MobileSettingsSheet(props: MobileSettingsSheetProps) {
  const permission = useConversationPermission({
    sessionKey: () => props.sessionKey,
    cwd: () => props.cwd,
  })
  const origin = () => (typeof window !== 'undefined' ? window.location.origin : '')

  return (
    <MobileSheet open={props.open} title="Mobile Settings" onClose={props.onClose}>
      <div class="mobile-settings-stack">
        <section class="mobile-settings-card" aria-label="Daemon Connection">
          <div class="mobile-settings-card-head">
            <span class="mobile-settings-label">Daemon Connection</span>
            <span
              class={`mobile-pill ${runtimeCapabilities().controlEnabled ? 'is-ok' : 'is-warn'}`}
            >
              {runtimeCapabilities().controlEnabled ? 'Control enabled' : 'Read-only'}
            </span>
          </div>
          <div class="mobile-settings-mono">{origin()}</div>
          <Show when={props.appVersionLabel}>
            {(ver) => <div class="mobile-settings-muted">{ver()}</div>}
          </Show>
        </section>

        <section class="mobile-settings-card" aria-label="Permission Mode">
          <div class="mobile-settings-card-head">
            <span class="mobile-settings-label">
              <Shield size={14} aria-hidden="true" />
              <span>Permission mode</span>
            </span>
          </div>
          <div class="mobile-perm-grid" role="group" aria-label="Quick permission mode">
            <For each={PERMISSION_MODE_LIST}>
              {(item) => {
                const active = () => permission.state().effectiveMode === item.mode
                return (
                  <button
                    type="button"
                    class={`mobile-perm-btn${active() ? ' is-active' : ''}`}
                    aria-pressed={active() ? 'true' : 'false'}
                    onClick={() => permission.setMode(item.mode)}
                  >
                    <span class="mobile-perm-title">{item.label}</span>
                    <span class="mobile-perm-desc">{item.description}</span>
                  </button>
                )
              }}
            </For>
          </div>
        </section>

        <Show when={runtimeCapabilities().isWebMode}>
          <button
            type="button"
            class="mobile-sheet-action is-danger"
            onClick={() => {
              props.onClose()
              triggerWebUnpair()
            }}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>Sign out / Unpair</span>
          </button>
        </Show>
      </div>
    </MobileSheet>
  )
}
