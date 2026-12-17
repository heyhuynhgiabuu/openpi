import { createSignal, createTrackedEffect, onCleanup, Show } from 'solid-js'
import type { BrowserConsoleEntry, BrowserDevicePreset, BrowserState } from '../../lib/ipc'
import { overlaysOpen } from '../../lib/overlayState'
import { useBrowserBounds } from '../../hooks/useBrowserBounds'
import type { PendingBrowserUrl } from '../../hooks/usePreviewTabs'
import { BrowserToolbar } from './BrowserToolbar'

export interface BrowserTabProps {
  active: () => boolean
  /** Attach the newest console errors/warnings to the composer. */
  onAttachConsole?: (entries: BrowserConsoleEntry[]) => void
  /** Attach a viewport screenshot to the composer; false when the cap is hit. */
  onAttachImage?: (image: { data: string; mimeType: 'image/png'; name?: string }) => boolean
  /** Register an in-flight capture so Send waits for the chip to land. */
  onTrackPendingImage?: (op: Promise<unknown>) => void
  /** Loopback URL waiting to be navigated once the tab is mounted. */
  pendingUrl?: () => PendingBrowserUrl | null
  /** Acknowledge a consumed pending URL by nonce. */
  onConsumePendingUrl?: (nonce: number) => void
}

export function BrowserTab(props: BrowserTabProps) {
  const [state, setState] = createSignal<BrowserState | null>(null)
  const [blockedReason, setBlockedReason] = createSignal<string | null>(null)
  const [picking, setPicking] = createSignal(false)
  const [capturing, setCapturing] = createSignal(false)
  const [agentControlling, setAgentControlling] = createSignal(false)
  const [placeholder, setPlaceholder] = createSignal<HTMLElement>()
  let disposed = false

  const viewVisible = () => props.active() && !overlaysOpen()
  useBrowserBounds({ el: placeholder, visible: viewVisible })

  {
    const offState = window.openpi.browser.onBrowserState((next) => {
      setState(next)
      setBlockedReason(null)
    })
    // Picker lifecycle pushes drive the toolbar state — regardless of whether
    // the pick came from the toolbar or the guest's context menu.
    const offPick = window.openpi.browser.onBrowserPickState((next) => {
      if (next.type === 'picking') {
        setPicking(true)
        setBlockedReason(null)
      } else if (next.type === 'idle') {
        setPicking(false)
      } else {
        setPicking(false)
        setBlockedReason(next.reason)
      }
    })
    const offAgent = window.openpi.browser.onBrowserAgentState((s) =>
      setAgentControlling(s.type === 'controlling')
    )
    // The `controlling` push that opened this tab fired before mount — fetch it.
    void window.openpi.browser
      .browserAgentGetState()
      .then((s) => setAgentControlling(s.type === 'controlling'))
      .catch(() => undefined)
    onCleanup(() => {
      disposed = true
      offState()
      offPick()
      offAgent()
      void window.openpi.browser.browserPickCancel().catch(() => undefined)
      void window.openpi.browser.browserClose().catch(() => undefined)
    })
  }

  // Picker state flows back over BROWSER_PICK_STATE — never set it locally.
  const togglePick = () => {
    if (picking()) {
      void window.openpi.browser.browserPickCancel().catch(() => undefined)
      return
    }
    void window.openpi.browser
      .browserPickStart()
      .catch((err: unknown) => setBlockedReason(err instanceof Error ? err.message : String(err)))
  }

  const capture = () => {
    if (capturing()) return
    setCapturing(true)
    setBlockedReason(null)
    const run = window.openpi.browser
      .browserCapture()
      .then((result) => {
        if (disposed) return
        if (result.type === 'blocked') setBlockedReason(result.reason)
        else {
          props.onAttachImage?.({
            data: result.data,
            mimeType: result.mimeType,
            name: result.name,
          })
        }
      })
      .catch((err: unknown) => {
        if (!disposed) setBlockedReason(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!disposed) setCapturing(false)
      })
    props.onTrackPendingImage?.(run)
  }

  const navigate = (url: string) => {
    setBlockedReason(null)
    void window.openpi.browser
      .browserNavigate(url)
      .then((result) => {
        if (result.type === 'blocked') setBlockedReason(result.reason)
      })
      .catch((err: unknown) => setBlockedReason(err instanceof Error ? err.message : String(err)))
  }

  // Registered after the state subscriptions above: the tab is listening
  // before any pending navigation fires, so blocked verdicts surface here.
  createTrackedEffect(() => {
    const next = props.pendingUrl?.()
    if (!next) return
    props.onConsumePendingUrl?.(next.nonce)
    navigate(next.url)
  })

  return (
    <div
      class="browser-tab"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && picking()) {
          setPicking(false)
          void window.openpi.browser.browserPickCancel().catch(() => undefined)
        }
      }}
    >
      <BrowserToolbar
        state={state}
        blockedReason={blockedReason}
        onNavigate={navigate}
        onHistory={(action) =>
          void window.openpi.browser.browserHistory(action).catch(() => undefined)
        }
        onDevice={(preset: BrowserDevicePreset) =>
          void window.openpi.browser.browserSetDevice(preset).catch(() => undefined)
        }
        onToggleMute={() =>
          void window.openpi.browser.browserSetMuted(!state()?.muted).catch(() => undefined)
        }
        onDevTools={() =>
          void window.openpi.browser
            .browserDevTools()
            .then((result) => {
              if (result.type === 'blocked') setBlockedReason(result.reason)
            })
            .catch((err: unknown) =>
              setBlockedReason(err instanceof Error ? err.message : String(err))
            )
        }
        picking={picking}
        onPickToggle={togglePick}
        capturing={capturing}
        onCapture={capture}
        agentControlling={agentControlling}
        onAttachConsole={() =>
          void window.openpi.browser
            .browserConsoleErrors()
            .then((result) => props.onAttachConsole?.(result.entries))
            .catch(() => undefined)
        }
        onStopAgent={() => void window.openpi.browser.browserAgentStop().catch(() => undefined)}
      />
      <div
        ref={setPlaceholder}
        class="browser-viewport"
        data-browser-viewport
        aria-label="Browser viewport"
      >
        <Show when={!state()}>
          <div class="browser-empty">
            Enter an address above — the page renders in a sandboxed browser view managed by
            Electron.
          </div>
        </Show>
      </div>
    </div>
  )
}
