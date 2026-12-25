/**
 * RemoteSection — Settings → Remote: desktop controls for the remote P0 server.
 * Toggle, pairing code display, and paired-device list with revocation.
 * Render-only: every action is an IPC call; decisions live in main.
 */
import { Show, createMemo, createSignal, onSettled } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { RemoteDeviceRole, RemoteStatus, ViewerInviteResult } from '../../lib/ipc'
import { RemoteDevicesList } from './RemoteDevicesList'
import { ViewerInviteCard } from './ViewerInviteCard'

interface PairingCode {
  code: string
  expiresAt: number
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
  const caps = () => runtimeCapabilities()
  const devices = createMemo(() => status()?.devices ?? [])
  const showDevices = () => (caps().canManageRemoteHost ? Boolean(status()?.enabled) : true)
  const canRevoke = () => caps().canManageDevices && (!caps().isWebMode || caps().controlEnabled)
  const canCreateViewerLink = () =>
    canRevoke() && typeof window.openpi.remoteCreateViewerInvite === 'function'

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

  const setRole = (id: number, role: RemoteDeviceRole) =>
    run(async () => {
      try {
        await window.openpi.remoteSetDeviceRole?.(id, role)
      } finally {
        if (!disposed) await refetch().catch(() => undefined)
      }
    })

  const createViewerInvite = async (input: {
    name?: string
    deviceTtlMinutes: number
  }): Promise<ViewerInviteResult> => {
    const fn = window.openpi.remoteCreateViewerInvite
    if (!fn) throw new Error('Viewer links are not supported on this host.')
    setBusy(true)
    try {
      return await fn(input)
    } finally {
      if (!disposed) setBusy(false)
    }
  }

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
      <h2 class="osp-section-head">
        {caps().canManageRemoteHost ? 'Remote Access (Mobile PWA)' : 'Paired Devices'}
      </h2>
      <div class="osp-card">
        <Show when={caps().canManageRemoteHost}>
          <div class={`osp-row${status()?.enabled ? '' : ' osp-row-last'}`}>
            <div class="osp-row-left">
              <div class="osp-row-name">
                <span>Remote monitoring</span>
                <Show when={status()?.enabled} fallback={<span class="osp-proxy-badge">Off</span>}>
                  <span class="mcp-pill mcp-pill-success">Serving :{status()?.port}</span>
                </Show>
              </div>
              <div class="osp-row-desc">
                Let paired devices watch sessions and approve gates at http://&lt;this-mac&gt;:
                {status()?.port ?? 8787}. The server stays off unless enabled here.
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
                  Off by default on every launch. Lets paired devices send prompts, steer, follow
                  up, or abort the active session; desktop policy and pre-apply review gates still
                  apply.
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
                  Generates a 6-digit code, valid for 5 minutes. Enter it in Coca Remote on the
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
          </Show>
        </Show>

        <Show when={showDevices()}>
          <Show when={canCreateViewerLink()}>
            <ViewerInviteCard
              busy={busy()}
              disabled={!canRevoke()}
              onCreate={createViewerInvite}
              onError={props.onError}
            />
          </Show>
          <RemoteDevicesList
            devices={devices()}
            currentDeviceId={status()?.currentDeviceId ?? null}
            protectedDeviceId={status()?.protectedDeviceId ?? null}
            isWebMode={caps().isWebMode}
            canRevoke={canRevoke()}
            canManageRoles={typeof window.openpi.remoteSetDeviceRole === 'function'}
            busy={busy()}
            isLastRow
            onRevoke={revoke}
            onSetRole={setRole}
          />
        </Show>
      </div>
    </section>
  )
}
