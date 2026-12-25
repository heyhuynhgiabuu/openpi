import { Bell, LogOut, Shield } from '@/lib/icons'
import { createSignal, createTrackedEffect, For, Show } from 'solid-js'
import { useConversationPermission } from '../../hooks/useConversationPermission'
import { runtimeCapabilities, triggerWebUnpair } from '../../lib/daemon/runtimeCapabilities'
import {
  disableWebPush,
  enableWebPush,
  getActiveWebPushClient,
  getWebPushStatus,
  isBrowserPushSupported,
  isIosSafariNotStandalone,
  sendTestWebPush,
  type WebPushStatus,
} from '../../lib/daemon/webPush'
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
  const [pushStatus, setPushStatus] = createSignal<WebPushStatus | null>(null)
  const [pushBusy, setPushBusy] = createSignal(false)
  const [pushError, setPushError] = createSignal<string | null>(null)
  const [pushTestNote, setPushTestNote] = createSignal<string | null>(null)
  const origin = () => (typeof window !== 'undefined' ? window.location.origin : '')

  createTrackedEffect(() => {
    if (!props.open || !runtimeCapabilities().isWebMode) return
    const client = getActiveWebPushClient()
    if (!client) return
    let cancelled = false
    setPushError(null)
    setPushTestNote(null)
    void getWebPushStatus(client)
      .then((status) => {
        if (!cancelled) setPushStatus(status)
      })
      .catch(() => {
        if (!cancelled) setPushStatus(null)
      })
    return () => {
      cancelled = true
    }
  })

  const togglePush = async () => {
    const client = getActiveWebPushClient()
    if (!client || pushBusy()) return
    setPushBusy(true)
    setPushError(null)
    setPushTestNote(null)
    try {
      if (pushStatus()?.subscribed) {
        await disableWebPush(client)
        setPushStatus(await getWebPushStatus(client))
      } else {
        setPushStatus(await enableWebPush(client))
      }
    } catch (err) {
      setPushError(err instanceof Error ? err.message : 'Failed to update push notifications.')
    } finally {
      setPushBusy(false)
    }
  }

  const sendTestPush = async () => {
    const client = getActiveWebPushClient()
    if (!client || pushBusy()) return
    setPushBusy(true)
    setPushError(null)
    setPushTestNote(null)
    try {
      const res = await sendTestWebPush(client)
      if (res.sent > 0) setPushTestNote('Test notification sent.')
      else setPushError(res.lastError ?? 'Push delivery failed.')
    } catch (err) {
      setPushError(err instanceof Error ? err.message : 'Failed to send test notification.')
    } finally {
      setPushBusy(false)
    }
  }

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
          <section class="mobile-settings-card" aria-label="Push Notifications">
            <div class="mobile-settings-card-head">
              <span class="mobile-settings-label">
                <Bell size={14} aria-hidden="true" />
                <span>Push notifications</span>
              </span>
              <Show when={pushStatus()}>
                {(st) => (
                  <span class={`mobile-pill${st().subscribed ? ' is-ok' : ''}`}>
                    {st().subscribed ? 'Enabled' : st().supported ? 'Off' : 'Unavailable'}
                  </span>
                )}
              </Show>
            </div>
            <Show
              when={isBrowserPushSupported()}
              fallback={
                <div class="mobile-settings-muted">
                  {isIosSafariNotStandalone()
                    ? 'Add Coca to your Home Screen via Safari Share menu to enable iOS push alerts.'
                    : 'Push notifications are not supported in this browser.'}
                </div>
              }
            >
              <button
                type="button"
                class="mobile-sheet-action"
                disabled={pushBusy() || !pushStatus()?.supported}
                onClick={() => void togglePush()}
              >
                <span>
                  {pushBusy()
                    ? 'Updating…'
                    : pushStatus()?.subscribed
                      ? 'Disable push alerts'
                      : 'Enable push alerts'}
                </span>
              </button>
              <Show when={pushStatus()?.subscribed}>
                <button
                  type="button"
                  class="mobile-sheet-action"
                  disabled={pushBusy()}
                  onClick={() => void sendTestPush()}
                >
                  <span>Send test notification</span>
                </button>
              </Show>
            </Show>
            <Show when={pushTestNote()}>
              {(note) => <div class="mobile-settings-muted">{note()}</div>}
            </Show>
            <Show when={pushError()}>
              {(err) => <div class="mobile-settings-muted">{err()}</div>}
            </Show>
          </section>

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
