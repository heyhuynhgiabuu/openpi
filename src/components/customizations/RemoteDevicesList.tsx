import { For, Show } from 'solid-js'
import type { RemoteDevice } from '../../lib/ipc'

function formatDeviceDetails(device: RemoteDevice): string {
  if (device.revokedAt) return `Revoked ${new Date(device.revokedAt).toLocaleString()}`
  const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : 'never'
  return `Paired ${new Date(device.createdAt).toLocaleString()} · Last seen ${lastSeen}`
}

export interface RemoteDevicesListProps {
  devices: readonly RemoteDevice[]
  currentDeviceId: number | null
  protectedDeviceId: number | null
  isWebMode: boolean
  canRevoke: boolean
  busy: boolean
  isLastRow: boolean
  onRevoke: (id: number) => void
}

export function RemoteDevicesList(props: RemoteDevicesListProps) {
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
            Pair new devices on the host with <code>openpi pair</code>.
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
                const showRevoke = () => !device.revokedAt && !isCurrent() && !isProtected()
                return (
                  <div class="osp-remote-device">
                    <div class="osp-remote-device-meta">
                      <div class="osp-remote-device-title">
                        <span>{device.name}</span>
                        <Show
                          when={device.revokedAt}
                          fallback={<span class="mcp-pill mcp-pill-success">Active</span>}
                        >
                          <span class="osp-pill-muted">Revoked</span>
                        </Show>
                        <Show when={isCurrent()}>
                          <span class="osp-pill-muted">This device</span>
                        </Show>
                        <Show when={isProtected()}>
                          <span class="osp-pill-muted">Local desktop</span>
                        </Show>
                      </div>
                      <div class="osp-row-desc">{formatDeviceDetails(device)}</div>
                    </div>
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
