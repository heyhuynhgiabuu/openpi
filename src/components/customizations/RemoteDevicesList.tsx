import { createEffect, createSignal, For, Show } from 'solid-js'
import type { RemoteDevice, RemoteDeviceRole } from '../../lib/ipc'

const MAX_TIMER_MS = 2_147_483_647

function formatRoleLabel(role: RemoteDeviceRole | undefined): string {
  if (role === 'operator') return 'Operator'
  if (role === 'viewer') return 'Viewer'
  return 'Owner'
}

function formatDeviceDetails(device: RemoteDevice, nowMs: number): string {
  if (device.revokedAt) return `Revoked ${new Date(device.revokedAt).toLocaleString()}`
  const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : 'never'
  const base = `Paired ${new Date(device.createdAt).toLocaleString()} · Last seen ${lastSeen}`
  if (device.expiresAt) {
    const expired = Date.parse(device.expiresAt) <= nowMs
    return `${base} · ${expired ? 'Expired' : 'Expires'} ${new Date(device.expiresAt).toLocaleString()}`
  }
  return base
}

export interface RemoteDevicesListProps {
  devices: readonly RemoteDevice[]
  currentDeviceId: number | null
  protectedDeviceId: number | null
  isWebMode: boolean
  canRevoke: boolean
  canManageRoles?: boolean
  busy: boolean
  isLastRow: boolean
  onRevoke: (id: number) => void
  onSetRole?: (id: number, role: RemoteDeviceRole) => void
}

export function RemoteDevicesList(props: RemoteDevicesListProps) {
  const [nowMs, setNowMs] = createSignal(Date.now())
  createEffect(
    () => {
      const now = nowMs()
      let earliest = Infinity
      for (const d of props.devices) {
        if (d.revokedAt || !d.expiresAt) continue
        const ms = Date.parse(d.expiresAt)
        if (Number.isFinite(ms) && ms > now && ms < earliest) earliest = ms
      }
      return Number.isFinite(earliest) ? earliest : null
    },
    (earliest) => {
      if (earliest === null) return
      const delay = Math.min(MAX_TIMER_MS, Math.max(50, earliest - Date.now()))
      const timer = setTimeout(() => setNowMs(Date.now()), delay)
      return () => clearTimeout(timer)
    }
  )

  return (
    <div
      class={`osp-row${props.devices.length > 0 ? ' osp-row--stacked' : ''}${props.isLastRow ? ' osp-row-last' : ''}`}
    >
      <div class="osp-row-left">
        <div class="osp-row-name">
          <span>Devices</span>
          <Show when={props.devices.length > 0}>
            <span class="mcp-count-pill">{props.devices.length}</span>
          </Show>
        </div>
        <Show when={props.devices.length === 0}>
          <div class="osp-row-desc">No devices paired yet.</div>
        </Show>
        <Show when={props.isWebMode}>
          <div class="osp-row-desc">
            Pair new devices on the host with <code>coca pair</code>.
            <Show when={!props.canRevoke}>
              {' '}
              Start the daemon with <code>--control-enabled</code> to revoke devices from the web.
            </Show>
          </div>
        </Show>
      </div>
      <Show when={props.devices.length > 0}>
        <div class="osp-row-right">
          <div class="osp-remote-device-list">
            <For each={props.devices}>
              {(device) => {
                const isCurrent = () =>
                  props.currentDeviceId !== null && device.id === props.currentDeviceId
                const isProtected = () =>
                  props.protectedDeviceId !== null && device.id === props.protectedDeviceId
                const isExpiring = () => Boolean(device.expiresAt)
                const isExpired = () =>
                  Boolean(device.expiresAt && Date.parse(device.expiresAt) <= nowMs())
                const showRevoke = () =>
                  !device.revokedAt && !isExpired() && !isCurrent() && !isProtected()
                const showRoleSelect = () =>
                  showRevoke() && !isExpiring() && Boolean(props.canManageRoles && props.onSetRole)
                return (
                  <div class="osp-remote-device">
                    <div class="osp-remote-device-meta">
                      <div class="osp-remote-device-title">
                        <span>{device.name}</span>
                        <Show
                          when={device.revokedAt || isExpired()}
                          fallback={<span class="mcp-pill mcp-pill-success">Active</span>}
                        >
                          <span class="osp-pill-muted">
                            {device.revokedAt ? 'Revoked' : 'Expired'}
                          </span>
                        </Show>
                        <span class="osp-pill-muted">{formatRoleLabel(device.role)}</span>
                        <Show when={isCurrent()}>
                          <span class="osp-pill-muted">This device</span>
                        </Show>
                        <Show when={isProtected()}>
                          <span class="osp-pill-muted">Local desktop</span>
                        </Show>
                      </div>
                      <div class="osp-row-desc">{formatDeviceDetails(device, nowMs())}</div>
                    </div>
                    <Show when={showRoleSelect()}>
                      <select
                        aria-label={`Role for ${device.name}`}
                        value={device.role ?? 'owner'}
                        disabled={props.busy || !props.canRevoke}
                        onChange={(e) => {
                          const next = e.currentTarget.value as RemoteDeviceRole
                          e.currentTarget.value = device.role ?? 'owner'
                          props.onSetRole?.(device.id, next)
                        }}
                      >
                        <option value="owner">Owner</option>
                        <option value="operator">Operator</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    </Show>
                    <Show when={showRevoke()}>
                      <button
                        type="button"
                        class="osp-action-btn osp-action-btn-danger"
                        disabled={props.busy || !props.canRevoke}
                        onClick={() => props.onRevoke(device.id)}
                      >
                        Revoke
                      </button>
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </div>
      </Show>
    </div>
  )
}
