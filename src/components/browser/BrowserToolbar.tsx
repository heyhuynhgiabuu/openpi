import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  ChevronRight,
  Code2,
  MousePointerClick,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
} from '@/lib/icons'
import { createSignal, createTrackedEffect, Show } from 'solid-js'
import type { BrowserDevicePreset, BrowserState } from '../../lib/ipc'

export interface BrowserToolbarProps {
  state: () => BrowserState | null
  blockedReason: () => string | null
  onNavigate: (url: string) => void
  onHistory: (action: 'back' | 'forward' | 'reload' | 'stop') => void
  onDevice: (preset: BrowserDevicePreset) => void
  onToggleMute?: () => void
  onDevTools: () => void
  picking: () => boolean
  onPickToggle: () => void
  capturing: () => boolean
  onCapture: () => void
  agentControlling: () => boolean
  onStopAgent: () => void
  onAttachConsole: () => void
}

export function BrowserToolbar(props: BrowserToolbarProps) {
  const [address, setAddress] = createSignal('')
  let addressEl: HTMLInputElement | undefined

  // Reflect navigations that didn't come through this input (redirects, link
  // clicks, popup folds, back/forward) — but never while the user is typing.
  createTrackedEffect(() => {
    const url = props.state()?.url
    if (url !== undefined && document.activeElement !== addressEl) setAddress(url)
  })

  const submit = () => {
    const value = address().trim()
    if (value) {
      props.onNavigate(value)
      // Give up focus so the live URL sync can reflect redirects immediately.
      addressEl?.blur()
    }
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
        ref={addressEl}
        type="text"
        class="browser-address"
        aria-label="Address"
        placeholder="Enter address"
        title={props.state()?.title ?? 'Address'}
        value={address()}
        onInput={(e) => setAddress(e.currentTarget.value)}
        onBlur={() => {
          const url = props.state()?.url
          if (url !== undefined) setAddress(url)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit()
          else if (e.key === 'Escape' && !e.isComposing) {
            e.preventDefault()
            e.stopPropagation()
            setAddress(props.state()?.url ?? '')
            addressEl?.blur()
          }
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
        aria-label="Pick element"
        aria-pressed={props.picking() ? 'true' : 'false'}
        title={props.picking() ? 'Cancel element pick (Esc)' : 'Pick element'}
        onClick={() => props.onPickToggle()}
      >
        <MousePointerClick size={15} />
      </button>
      <button
        type="button"
        class="browser-tool-btn"
        aria-label="Attach screenshot to chat"
        title="Attach screenshot to chat"
        disabled={!props.state()?.url || props.state()?.url === 'about:blank' || props.capturing()}
        onClick={() => props.onCapture()}
      >
        <Camera size={15} />
      </button>
      <Show when={props.onToggleMute}>
        {(onToggle) => {
          const isMuted = () => Boolean(props.state()?.muted)
          return (
            <button
              type="button"
              class="browser-tool-btn"
              disabled={!props.state()}
              aria-label={isMuted() ? 'Unmute browser audio' : 'Mute browser audio'}
              aria-pressed={isMuted() ? 'true' : 'false'}
              title={isMuted() ? 'Unmute tab' : 'Mute tab'}
              onClick={() => onToggle()()}
            >
              <Show when={isMuted()} fallback={<Volume2 size={15} />}>
                <VolumeX size={15} />
              </Show>
            </button>
          )
        }}
      </Show>
      <button
        type="button"
        class="browser-tool-btn"
        aria-label="DevTools"
        onClick={() => props.onDevTools()}
      >
        <Code2 size={15} />
      </button>
      <Show when={(props.state()?.consoleErrorCount ?? 0) > 0}>
        <button
          type="button"
          class="browser-tool-btn browser-console-badge"
          aria-label={`Attach ${props.state()?.consoleErrorCount} console errors to chat`}
          title={`${props.state()?.consoleErrorCount} console errors — attach to chat`}
          onClick={() => props.onAttachConsole()}
        >
          <AlertTriangle size={15} />
          <span class="browser-console-count">{props.state()?.consoleErrorCount}</span>
        </button>
      </Show>
      <Show when={props.agentControlling()}>
        <div class="browser-agent-badge" role="status">
          <span>Agent is controlling this browser</span>
          <button type="button" class="browser-agent-stop" onClick={() => props.onStopAgent()}>
            Stop
          </button>
        </div>
      </Show>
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
