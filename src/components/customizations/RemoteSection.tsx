/**
 * RemoteSection — Settings → Remote: desktop controls for the remote P0 server.
 * Toggle, pairing code display, and paired-device list with revocation.
 * Render-only: every action is an IPC call; decisions live in main.
 */
import { For, Show, createMemo, createSignal, onSettled } from 'solid-js'
import type { RemoteStatus } from '../../lib/ipc'

interface PairingCode {
  code: string
  expiresAt: number
}

function formatDeviceDetails(device: RemoteStatus['devices'][number]): string {
  if (device.revokedAt) return `Revoked ${new Date(device.revokedAt).toLocaleString()}`
  const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : 'never'
  return `Paired ${new Date(device.createdAt).toLocaleString()} · Last seen ${lastSeen}`
}

export function RemoteSection(props: {
  highlighted?: boolean
  onError: (message: string) => void
}) {
  const [status, setStatus] = createSignal<RemoteStatus | undefined>(undefined)
  const [loading, setLoading] = createSignal(true)
  const [pairing, setPairing] = createSignal<PairingCode | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  const devices = createMemo(() => status()?.devices ?? [])

  let reqId = 0
  let disposed = false
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  const refetch = async (): Promise<void> => {
    const id = ++reqId
    setLoading(true)
    try {
      const next = await window.openpi.remoteStatus()
      if (id === reqId) setStatus(next)
    } catch (error) {
      if (id === reqId) props.onError(error instanceof Error ? error.message : String(error))
    } finally {
      if (id === reqId) setLoading(false)
    }
  }

  onSettled(() => {
    disposed = false
    void refetch()
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      disposed = true
      reqId += 1
      clearInterval(timer)
      if (copyTimer !== undefined) {
        clearTimeout(copyTimer)
        copyTimer = undefined
      }
    }
  })

  const run = (action: () => Promise<void>): void => {
    setBusy(true)
    void action()
      .catch((error) => {
        if (!disposed) props.onError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!disposed) setBusy(false)
      })
  }

  const setEnabled = (enabled: boolean) =>
    run(async () => {
      await window.openpi.remoteSetEnabled(enabled)
      if (disposed) return
      if (!enabled) setPairing(null)
      await refetch()
    })

  const setControlEnabled = (enabled: boolean) =>
    run(async () => {
      await window.openpi.remoteSetControlEnabled(enabled)
      if (!disposed) await refetch()
    })

  const beginPairing = () =>
    run(async () => {
      const next = await window.openpi.remoteBeginPairing()
      if (disposed) return
      setPairing(next)
      setCopied(false)
    })

  const cancelPairing = () =>
    run(async () => {
      await window.openpi.remoteCancelPairing()
      if (!disposed) setPairing(null)
    })

  const revoke = (id: number) =>
    run(async () => {
      await window.openpi.remoteRevokeDevice(id)
      if (!disposed) await refetch()
    })

  const copyCode = (): void => {
    const code = pairing()?.code
    if (!code) return
    if (typeof navigator.clipboard?.writeText !== 'function') {
      props.onError('Clipboard access is unavailable.')
      return
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        if (disposed) return
        setCopied(true)
        if (copyTimer !== undefined) clearTimeout(copyTimer)
        copyTimer = setTimeout(() => {
          copyTimer = undefined
          if (!disposed) setCopied(false)
        }, 1500)
      })
      .catch((error) => {
        if (!disposed) props.onError(error instanceof Error ? error.message : String(error))
      })
  }

  const expiresIn = (): string => {
    void now() // tick: recompute while the countdown is visible
    const seconds = Math.max(0, Math.round(((pairing()?.expiresAt ?? 0) - Date.now()) / 1000))
    if (seconds === 0) return 'expired'
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  }

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="remote"
    >
      <h2 class="osp-section-head">Remote Access (Mobile PWA)</h2>
      <div class="osp-card">
        <div class={`osp-row${status()?.enabled ? '' : ' osp-row-last'}`}>
          <div class="osp-row-left">
            <div class="osp-row-name">
              <span>Remote monitoring</span>
              <Show when={status()?.enabled} fallback={<span class="osp-proxy-badge">Off</span>}>
                <span class="mcp-pill mcp-pill-success">Serving :{status()?.port}</span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Let paired devices on your tailnet watch sessions and approve gates at
              http://&lt;this-mac&gt;:{status()?.port ?? 8787}. The server stays off unless enabled
              here.
            </div>
          </div>
          <div class="osp-row-right">
            <button
              type="button"
              role="switch"
              aria-checked={status()?.enabled ? 'true' : 'false'}
              aria-label="Remote monitoring"
              class={`osp-toggle${status()?.enabled ? ' is-on' : ''}`}
              disabled={busy() || loading()}
              onClick={() => setEnabled(!(status()?.enabled ?? false))}
            >
              <span class="osp-toggle-thumb" />
            </button>
          </div>
        </div>

        <Show when={status()?.enabled}>
          <div class="osp-row">
            <div class="osp-row-left">
              <div class="osp-row-name">Remote control (prompt, steer, abort)</div>
              <div class="osp-row-desc">
                Off by default on every launch. Lets paired devices send prompts, steer, follow up,
                or abort the active session; desktop policy and pre-apply review gates still apply.
              </div>
            </div>
            <div class="osp-row-right">
              <button
                type="button"
                role="switch"
                aria-checked={status()?.controlEnabled ? 'true' : 'false'}
                aria-label="Remote control"
                class={`osp-toggle${status()?.controlEnabled ? ' is-on' : ''}`}
                disabled={busy()}
                onClick={() => setControlEnabled(!(status()?.controlEnabled ?? false))}
              >
                <span class="osp-toggle-thumb" />
              </button>
            </div>
          </div>

          <div class="osp-row">
            <div class="osp-row-left">
              <div class="osp-row-name">Pair a device</div>
              <div class="osp-row-desc">
                Generates a 6-digit code, valid for 5 minutes. Enter it in OpenPi Remote on the
                phone.
              </div>
              <Show when={pairing()}>
                {(active) => (
                  <div class="osp-remote-pairing">
                    <div class="osp-remote-code-line">
                      <span class="osp-remote-code">{active().code}</span>
                      <button type="button" class="osp-action-btn" onClick={copyCode}>
                        {copied() ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div class="osp-row-desc">Expires in {expiresIn()}</div>
                  </div>
                )}
              </Show>
            </div>
            <div class="osp-row-right">
              <button
                type="button"
                class="osp-action-btn"
                disabled={busy()}
                onClick={() => (pairing() ? cancelPairing() : beginPairing())}
              >
                {pairing() ? 'Cancel' : 'Show code'}
              </button>
            </div>
          </div>

          <div class={`osp-row${devices().length > 0 ? ' osp-row--stacked' : ''} osp-row-last`}>
            <div class="osp-row-left">
              <div class="osp-row-name">
                <span>Devices</span>
                <Show when={devices().length > 0}>
                  <span class="mcp-count-pill">{devices().length}</span>
                </Show>
              </div>
              <Show when={devices().length === 0}>
                <div class="osp-row-desc">No devices paired yet.</div>
              </Show>
            </div>
            <Show when={devices().length > 0}>
              <div class="osp-row-right">
                <div class="osp-remote-device-list">
                  <For each={devices()}>
                    {(device) => (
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
                          </div>
                          <div class="osp-row-desc">{formatDeviceDetails(device)}</div>
                        </div>
                        <Show when={!device.revokedAt}>
                          <button
                            type="button"
                            class="osp-action-btn osp-action-btn-danger"
                            disabled={busy()}
                            onClick={() => revoke(device.id)}
                          >
                            Revoke
                          </button>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </section>
  )
}
