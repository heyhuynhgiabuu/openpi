import { createSignal, onCleanup, Show } from 'solid-js'
import type { BrowserDevicePreset, BrowserState } from '../../lib/ipc'
import { overlaysOpen } from '../../lib/overlayState'
import { useBrowserBounds } from '../../hooks/useBrowserBounds'
import { BrowserToolbar } from './BrowserToolbar'

export interface BrowserTabProps {
  active: () => boolean
}

export function BrowserTab(props: BrowserTabProps) {
  const [state, setState] = createSignal<BrowserState | null>(null)
  const [blockedReason, setBlockedReason] = createSignal<string | null>(null)
  const [placeholder, setPlaceholder] = createSignal<HTMLElement>()

  const viewVisible = () => props.active() && !overlaysOpen()
  useBrowserBounds({ el: placeholder, visible: viewVisible })

  {
    const offState = window.openpi.browser.onBrowserState((next) => {
      setState(next)
      setBlockedReason(null)
    })
    onCleanup(() => {
      offState()
      void window.openpi.browser.browserClose().catch(() => undefined)
    })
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

  return (
    <div class="browser-tab">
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
        onDevTools={() => void window.openpi.browser.browserDevTools().catch(() => undefined)}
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
