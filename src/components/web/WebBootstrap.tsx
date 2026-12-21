import { createSignal, onCleanup, onSettled, Show } from 'solid-js'
import App from '../../App'
import { createDaemonClient, DaemonRpcError } from '../../lib/daemon/daemonClient'
import {
  registerWebUnpairHandler,
  resetRuntimeCapabilities,
  runtimeCapabilities,
} from '../../lib/daemon/runtimeCapabilities'
import type { SseStatus } from '../../lib/daemon/sseStream'
import { createWebOpenPiAdapter, type WebOpenPiAdapter } from '../../lib/daemon/webOpenPiAdapter'
import { writeStoredActiveSession } from '../../lib/daemon/webOpenPiState'
import { WebPairingGate } from './WebPairingGate'
import { WebWorkspacePickerModal } from './WebWorkspacePickerModal'

const DEVICE_TOKEN_STORAGE_KEY = 'openpi:web:deviceToken'

function readStoredToken(): string | null {
  try {
    return typeof localStorage !== 'undefined'
      ? localStorage.getItem(DEVICE_TOKEN_STORAGE_KEY)
      : null
  } catch {
    return null
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (token) localStorage.setItem(DEVICE_TOKEN_STORAGE_KEY, token)
    else localStorage.removeItem(DEVICE_TOKEN_STORAGE_KEY)
  } catch {
    // Storage unavailable.
  }
}

type BootstrapPhase = 'checking' | 'pairing' | 'error' | 'ready'

export function WebBootstrap() {
  const [phase, setPhase] = createSignal<BootstrapPhase>('checking')
  const [pairError, setPairError] = createSignal<string | null>(null)
  const [bootError, setBootError] = createSignal<string | null>(null)
  const [sseStatus, setSseStatus] = createSignal<SseStatus>('closed')
  const [wsPickerOpen, setWsPickerOpen] = createSignal(false)
  const attach = typeof window !== 'undefined' ? window.openpiAttach : undefined
  let token = attach ? null : readStoredToken()
  let tokenLoaded = !attach
  let adapter: WebOpenPiAdapter | null = null
  let resolvePicker: ((result: { cancelled: boolean; path?: string }) => void) | null = null
  let connectAttempt = 0
  let disposed = false

  const closePicker = (result: { cancelled: boolean; path?: string }) => {
    if (!disposed) setWsPickerOpen(false)
    const pending = resolvePicker
    resolvePicker = null
    pending?.(result)
  }

  const teardownAdapter = () => {
    closePicker({ cancelled: true })
    adapter?.dispose()
    adapter = null
    registerWebUnpairHandler(null)
    if (!disposed) {
      resetRuntimeCapabilities()
      setSseStatus('closed')
    }
  }

  const unpair = (message?: string) => {
    connectAttempt += 1
    token = null
    tokenLoaded = true
    if (attach) void attach.clearToken().catch(() => undefined)
    else writeStoredToken(null)
    writeStoredActiveSession(null)
    void client.closeFileSession().catch(() => undefined)
    teardownAdapter()
    setBootError(null)
    setPairError(
      message ??
        (attach?.isLocalSocket
          ? 'Detached from local-attach.token for this window. Enter a pairing code or restart Electron to re-read the local token.'
          : null)
    )
    setPhase('pairing')
  }

  const client = createDaemonClient({
    baseUrl: typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8787',
    getToken: () => token,
    onUnauthorized: () => {
      if (!disposed) unpair('Session expired or device was revoked. Pair again to continue.')
    },
  })

  const connect = async () => {
    const attempt = ++connectAttempt
    if (!tokenLoaded && attach) {
      setBootError(null)
      setPhase('checking')
      try {
        const loaded = await attach.loadToken()
        if (disposed || attempt !== connectAttempt) return
        if (!tokenLoaded) {
          token = loaded
          tokenLoaded = true
        }
      } catch (err) {
        if (disposed || attempt !== connectAttempt) return
        teardownAdapter()
        setBootError(err instanceof Error ? err.message : 'Unable to load attach token')
        setPhase('error')
        return
      }
    }
    if (!token) {
      if (attach?.isLocalSocket && !pairError()) {
        setPairError(
          'Local attach token is missing or unreadable. Start the daemon with --local-attach-token or pair with a code.'
        )
      }
      setPhase('pairing')
      return
    }
    setBootError(null)
    setPhase('checking')
    try {
      await client.health()
      if (disposed || attempt !== connectAttempt || !token) return
      teardownAdapter()
      const next = createWebOpenPiAdapter({
        client,
        onStreamStatus: (status) => {
          if (!disposed) setSseStatus(status)
        },
        requestWorkspacePick: () =>
          new Promise((resolve) => {
            if (resolvePicker) resolvePicker({ cancelled: true })
            resolvePicker = resolve
            setWsPickerOpen(true)
          }),
      })
      adapter = next
      window.openpi = next.api
      registerWebUnpairHandler(() => unpair())
      await next.bootstrap()
      if (!disposed && attempt === connectAttempt && adapter === next) setPhase('ready')
    } catch (err) {
      if (disposed || attempt !== connectAttempt) return
      if (err instanceof DaemonRpcError && err.status === 401) {
        unpair('Session expired or device was revoked. Pair again to continue.')
        return
      }
      teardownAdapter()
      setBootError(err instanceof Error ? err.message : 'Unable to connect to daemon')
      setPhase('error')
    }
  }

  onSettled(() => {
    void connect()
  })

  onCleanup(() => {
    disposed = true
    teardownAdapter()
  })

  const handlePaired = (deviceToken: string) => {
    token = deviceToken
    tokenLoaded = true
    if (attach) void attach.saveToken(deviceToken).catch(() => undefined)
    else writeStoredToken(deviceToken)
    setPairError(null)
    void connect()
  }

  const showBanner = () =>
    phase() === 'ready' && (!runtimeCapabilities().controlEnabled || sseStatus() === 'reconnecting')

  return (
    <>
      <Show when={phase() === 'checking'}>
        <div class="web-pair-screen">
          <div class="web-pair-card web-pair-loading">Connecting to OpenPi daemon…</div>
        </div>
      </Show>

      <Show when={phase() === 'pairing'}>
        <WebPairingGate client={client} initialError={pairError()} onPaired={handlePaired} />
      </Show>

      <Show when={phase() === 'error'}>
        <div class="web-pair-screen">
          <div class="web-pair-card" role="alert">
            <div class="web-pair-brand">
              <h1>Unable to connect to OpenPi Daemon</h1>
              <p>{bootError() ?? 'The daemon could not be reached. Your pairing token is kept.'}</p>
            </div>
            <div class="web-pair-actions">
              <button type="button" class="button-primary" onClick={() => void connect()}>
                Retry
              </button>
              <button type="button" class="button-ghost" onClick={() => unpair()}>
                Sign out / use another code
              </button>
            </div>
          </div>
        </div>
      </Show>

      <Show when={phase() === 'ready'}>
        <Show when={showBanner()}>
          <div class="web-status-banner" role="status">
            <Show when={sseStatus() === 'reconnecting'}>
              <span>Reconnecting to daemon…</span>
            </Show>
            <Show when={sseStatus() !== 'reconnecting' && !runtimeCapabilities().controlEnabled}>
              <span>Read-only mode — start daemon with --control-enabled to send commands.</span>
            </Show>
          </div>
        </Show>
        <App />
        <WebWorkspacePickerModal
          open={wsPickerOpen()}
          client={client}
          onSelect={(workspacePath) => closePicker({ cancelled: false, path: workspacePath })}
          onClose={() => closePicker({ cancelled: true })}
        />
      </Show>
    </>
  )
}
