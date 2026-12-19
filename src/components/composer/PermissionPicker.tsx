import { Check, ChevronDown, Lock, Shield, Zap } from '@/lib/icons'
import { For, Match, Show, Switch } from 'solid-js'
import {
  PERMISSION_MODE_LIST,
  PERMISSION_MODE_META,
  type ConversationPermissionState,
  type PermissionMode,
} from '../../lib/permissionTypes'

export interface PermissionPickerProps {
  open: boolean
  state: ConversationPermissionState
  onToggle: () => void
  onSelect: (mode: PermissionMode) => void
  onClose: () => void
  wrapperRef: (el: HTMLDivElement) => void
}

function ModeIcon(props: { mode: PermissionMode; size?: number }) {
  const size = () => props.size ?? 12
  return (
    <Switch fallback={<Shield size={size()} strokeWidth={2} />}>
      <Match when={props.mode === 'strict'}>
        <Lock size={size()} strokeWidth={2} />
      </Match>
      <Match when={props.mode === 'yolo'}>
        <Zap size={size()} strokeWidth={2} />
      </Match>
    </Switch>
  )
}

export function PermissionPicker(props: PermissionPickerProps) {
  const activeMeta = () => PERMISSION_MODE_META[props.state.effectiveMode]
  const heading = () =>
    props.state.scope === 'remote' ? 'Remote Permissions' : 'Local Permissions'

  return (
    <div ref={(el) => props.wrapperRef(el)} class="composer-picker composer-permission-picker">
      <button
        type="button"
        class={`composer-tool-btn composer-permission-btn is-mode-${props.state.effectiveMode}${props.open ? ' is-open' : ''}`}
        onClick={props.onToggle}
        title={`${heading()}: ${activeMeta().label} — ${activeMeta().description}`}
        aria-haspopup="listbox"
        aria-expanded={props.open ? 'true' : 'false'}
      >
        <ModeIcon mode={props.state.effectiveMode} size={12} />
        <span class="composer-tool-label">{activeMeta().label}</span>
        <ChevronDown size={11} strokeWidth={2} />
      </button>

      <Show when={props.open}>
        <div
          class="composer-dropdown composer-dropdown-up composer-permission-menu"
          role="listbox"
          aria-label={heading()}
        >
          <div class="composer-permission-header">{heading()}</div>
          <For each={PERMISSION_MODE_LIST}>
            {(item) => {
              const isActive = () => props.state.effectiveMode === item.mode
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={isActive() ? 'true' : 'false'}
                  class={`composer-drop-item composer-permission-option${isActive() ? ' is-active' : ''}`}
                  onClick={() => {
                    props.onSelect(item.mode)
                    props.onClose()
                  }}
                >
                  <span class="composer-permission-icon">
                    <ModeIcon mode={item.mode} size={14} />
                  </span>
                  <span class="composer-permission-copy">
                    <span class="composer-permission-title-row">
                      <span class="composer-drop-name">{item.label}</span>
                    </span>
                    <span class="composer-permission-desc">{item.description}</span>
                  </span>
                  <Show when={isActive()}>
                    <span class="composer-permission-check" aria-hidden="true">
                      <Check size={13} strokeWidth={2.2} />
                    </span>
                  </Show>
                </button>
              )
            }}
          </For>
          <Show when={props.state.sandbox}>
            {(sandbox) => (
              <div
                class={`composer-permission-footer${sandbox().active ? ' is-active' : ' is-inactive'}`}
                title={sandbox().reason}
              >
                {props.state.scope === 'remote'
                  ? 'Unsandboxed (SSH remote)'
                  : sandbox().active
                    ? sandbox().backend === 'linux-bwrap'
                      ? 'Filesystem sandbox active (Linux)'
                      : sandbox().scope === 'filesystem-network'
                        ? 'FS + network sandbox active (macOS)'
                        : 'Filesystem sandbox active (macOS)'
                    : 'Filesystem sandbox inactive'}
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  )
}
