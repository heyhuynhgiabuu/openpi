import { ArrowLeft, ChevronRight, Code2, RotateCcw, Square } from '@/lib/icons'
import { createSignal, Show } from 'solid-js'
import type { BrowserDevicePreset, BrowserState } from '../../lib/ipc'

export interface BrowserToolbarProps {
  state: () => BrowserState | null
  blockedReason: () => string | null
  onNavigate: (url: string) => void
  onHistory: (action: 'back' | 'forward' | 'reload' | 'stop') => void
  onDevice: (preset: BrowserDevicePreset) => void
  onDevTools: () => void
}

export function BrowserToolbar(props: BrowserToolbarProps) {
  const [address, setAddress] = createSignal('')

  const submit = () => {
    const value = address().trim()
    if (value) props.onNavigate(value)
  }

  return (
    <div class="browser-toolbar" role="toolbar" aria-label="Browser controls">
      <button
        type="button"
        class="browser-tool-btn"
        aria-label="Back"
        disabled={!props.state()?.canGoBack}
        onClick={() => props.onHistory('back')}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        type="button"
        class="browser-tool-btn"
        aria-label="Forward"
        disabled={!props.state()?.canGoForward}
        onClick={() => props.onHistory('forward')}
      >
        <ChevronRight size={15} />
      </button>
      <Show
        when={props.state()?.loading}
        fallback={
          <button
            type="button"
            class="browser-tool-btn"
            aria-label="Reload"
            onClick={() => props.onHistory('reload')}
          >
            <RotateCcw size={15} />
          </button>
        }
      >
        <button
          type="button"
          class="browser-tool-btn"
          aria-label="Stop"
          onClick={() => props.onHistory('stop')}
        >
          <Square size={13} />
        </button>
      </Show>
      <input
        type="text"
        class="browser-address"
        aria-label="Address"
        placeholder="Search or enter address"
        value={address()}
        onInput={(e) => setAddress(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit()
        }}
      />
      <select
        class="browser-device"
        aria-label="Device preset"
        onChange={(e) => {
          const value = e.currentTarget.value
          if (
            value === 'responsive' ||
            value === 'mobile' ||
            value === 'tablet' ||
            value === 'desktop'
          ) {
            props.onDevice(value)
          }
        }}
      >
        <option value="responsive">Responsive</option>
        <option value="mobile">Mobile 390×844</option>
        <option value="tablet">Tablet 820×1180</option>
        <option value="desktop">Desktop 1440×900</option>
      </select>
      <button
        type="button"
        class="browser-tool-btn"
        aria-label="DevTools"
        onClick={() => props.onDevTools()}
      >
        <Code2 size={15} />
      </button>
      <Show when={props.blockedReason()}>
        {(reason) => (
          <div class="browser-blocked" role="status">
            {reason()}
          </div>
        )}
      </Show>
    </div>
  )
}
