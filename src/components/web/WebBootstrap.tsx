import { createSignal, onCleanup, onSettled, Show } from 'solid-js'
import App from '../../App'
import { createDaemonClient, DaemonRpcError } from '../../lib/daemon/daemonClient'
import {
  registerWebUnpairHandler,
  resetRuntimeCapabilities,
} from '../../lib/daemon/runtimeCapabilities'
import type { SseStatus } from '../../lib/daemon/sseStream'
import { createWebOpenPiAdapter, type WebOpenPiAdapter } from '../../lib/daemon/webOpenPiAdapter'
import { writeStoredActiveSession } from '../../lib/daemon/webOpenPiState'
import { disableWebPush, registerWebPushClient, startPushPresence } from '../../lib/daemon/webPush'
import {
  consumeViewerInviteFromHash,
  readInitialWebToken,
  readOwnerToken,
  redeemViewerInviteHttp,
  writeOwnerToken,
  writePendingViewerInvite,
  writeViewerToken,
  type ActiveTokenSlot,
} from '../../lib/daemon/webTokenStorage'
import { WebPairingGate } from './WebPairingGate'
import { WebStatusBanner } from './WebStatusBanner'
import { WebWorkspacePickerModal } from './WebWorkspacePickerModal'

type BootstrapPhase = 'checking' | 'pairing' | 'error' | 'ready'

const OWNER_SELF_CLICK_NOTICE =
  'Already signed in on this browser — viewer link was not redeemed. Open it in a private window to preview.'

export function WebBootstrap() {
  const [phase, setPhase] = createSignal<BootstrapPhase>('checking')
  const [pairError, setPairError] = createSignal<string | null>(null)
  const [bootError, setBootError] = createSignal<string | null>(null)
  const [viewerNotice, setViewerNotice] = createSignal<string | null>(null)
  const [sseStatus, setSseStatus] = createSignal<SseStatus>('closed')
  const [cfAccessExpired, setCfAccessExpired] = createSignal(false)
  const [wsPickerOpen, setWsPickerOpen] = createSignal(false)

  const initial = readInitialWebToken()
  let pendingViewerInvite = consumeViewerInviteFromHash()
  let token: string | null = initial?.token ?? null
  let tokenSlot: ActiveTokenSlot = initial?.slot ?? 'owner'
  let adapter: WebOpenPiAdapter | null = null
  let stopPresence: (() => void) | null = null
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
    stopPresence?.()
    stopPresence = null
    registerWebPushClient(null)
    adapter?.dispose()
    adapter = null
    registerWebUnpairHandler(null)
    if (!disposed) {
      resetRuntimeCapabilities()
      setSseStatus('closed')
    }
  }

  const clearPendingViewerInvite = () => {
    pendingViewerInvite = null
    writePendingViewerInvite(null)
  }

  const unpair = (message?: string) => {
    connectAttempt += 1
    clearPendingViewerInvite()
    stopPresence?.()
    stopPresence = null
    const prevToken = token
    if (prevToken && tokenSlot === 'owner') {
      const cleanupClient = createDaemonClient({
        baseUrl: client.baseUrl,
        getToken: () => prevToken,
      })
      void disableWebPush(cleanupClient).catch(() => undefined)
    }
    token = null
    if (tokenSlot === 'viewer') writeViewerToken(null)
    else writeOwnerToken(null)
    tokenSlot = 'owner'
    writeStoredActiveSession(null)
    void client.closeFileSession().catch(() => undefined)
    teardownAdapter()
    setCfAccessExpired(false)
    setBootError(null)
    setViewerNotice(null)
    setPairError(message ?? null)
    setPhase('pairing')
  }

  const client = createDaemonClient({
    baseUrl: typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8787',
    getToken: () => token,
    onUnauthorized: () => {
      if (!disposed) unpair('Session expired or device was revoked. Pair again to continue.')
    },
    onCfAccessExpired: () => {
      if (!disposed && phase() !== 'pairing') setCfAccessExpired(true)
    },
  })

  const redeemInviteIfPending = async (): Promise<boolean> => {
    const invite = pendingViewerInvite
    if (!invite) return false
    const existingOwner = readOwnerToken()
    if (existingOwner) {
      // Probe with a throwaway client so a stale 401 does not fire `unpair()` and cancel `connectAttempt`.
      const probeClient = createDaemonClient({
        baseUrl: client.baseUrl,
        getToken: () => existingOwner,
      })
      try {
        await probeClient.health()
        clearPendingViewerInvite()
        token = existingOwner
        tokenSlot = 'owner'
        if (!disposed) setViewerNotice(OWNER_SELF_CLICK_NOTICE)
        return false
      } catch (err) {
        if (err instanceof DaemonRpcError && err.code === 'unauthorized') {
          writeOwnerToken(null)
          token = null
        } else {
          throw err
        }
      }
    }
    const redeemed = await redeemViewerInviteHttp(client.baseUrl, invite)
    clearPendingViewerInvite()
    token = redeemed.deviceToken
    tokenSlot = 'viewer'
    writeViewerToken(redeemed.deviceToken)
    return true
  }

  const connect = async () => {
    const attempt = ++connectAttempt
    setBootError(null)
    setPhase('checking')
    try {
      await redeemInviteIfPending()
      if (disposed || attempt !== connectAttempt) return
      if (!token) {
        setPhase('pairing')
        return
      }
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
      if (tokenSlot !== 'viewer') registerWebPushClient(client)
      await next.bootstrap()
      if (!disposed && attempt === connectAttempt && adapter === next) {
        if (tokenSlot !== 'viewer') stopPresence = startPushPresence(client)
        setPhase('ready')
      }
    } catch (err) {
      if (disposed || attempt !== connectAttempt) return
      if (err instanceof DaemonRpcError && err.code === 'bad_code') {
        clearPendingViewerInvite()
        setPairError(err.message)
        setPhase('pairing')
        return
      }
      if (err instanceof DaemonRpcError && err.code === 'cf_access_invalid') {
        setCfAccessExpired(true)
        teardownAdapter()
        setBootError(err.message)
        setPhase('error')
        return
      }
      if (err instanceof DaemonRpcError && err.code === 'unauthorized') {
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
    clearPendingViewerInvite()
    token = deviceToken
    tokenSlot = 'owner'
    writeOwnerToken(deviceToken)
    setCfAccessExpired(false)
    setPairError(null)
    void connect()
  }

  const reloadPage = () => {
    if (typeof window !== 'undefined') window.location.reload()
  }

  return (
    <>
      <Show when={phase() === 'checking'}>
        <div class="web-pair-screen">
          <div class="web-pair-card web-pair-loading">Connecting to Coca daemon…</div>
        </div>
      </Show>

      <Show when={phase() === 'pairing'}>
        <WebPairingGate client={client} initialError={pairError()} onPaired={handlePaired} />
      </Show>

      <Show when={phase() === 'error'}>
        <div class="web-pair-screen">
          <div class="web-pair-card" role="alert">
            <div class="web-pair-brand">
              <h1>Unable to connect to Coca Daemon</h1>
              <p>{bootError() ?? 'The daemon could not be reached. Your pairing token is kept.'}</p>
            </div>
            <div class="web-pair-actions">
              <Show
                when={!cfAccessExpired()}
                fallback={
                  <button type="button" class="button-primary" onClick={reloadPage}>
                    Reload to sign in
                  </button>
                }
              >
                <button type="button" class="button-primary" onClick={() => void connect()}>
                  Retry
                </button>
              </Show>
              <button type="button" class="button-ghost" onClick={() => unpair()}>
                Sign out / use another code
              </button>
            </div>
          </div>
        </div>
      </Show>

      <Show when={phase() === 'ready'}>
        <WebStatusBanner
          cfAccessExpired={cfAccessExpired()}
          viewerNotice={viewerNotice()}
          sseStatus={sseStatus()}
          onReload={reloadPage}
          onDismissNotice={() => setViewerNotice(null)}
          onLeaveView={() => unpair()}
        />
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
