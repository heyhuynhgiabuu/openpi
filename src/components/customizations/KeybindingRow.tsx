import { RotateCcw, X } from '@/lib/icons'
import { For, Show } from 'solid-js'
import {
  formatKeyLabel,
  splitKeyCombo,
  type KeybindingActionId,
  type KeybindingEntry,
} from '../../lib/keybindings'

interface KeybindingRowProps {
  entry: KeybindingEntry
  isRecording: boolean
  hasConflict: boolean
  onClear: (id: KeybindingActionId) => void
  onReset: (id: KeybindingActionId) => void
  onToggleRecord: (id: KeybindingActionId) => void
}

export function KeybindingRow(props: KeybindingRowProps) {
  const isDefault = () => !props.entry.isModified

  return (
    <div
      class={`kbd-row${props.isRecording ? ' is-recording' : ''}${props.hasConflict ? ' has-conflict' : ''}`}
    >
      <div class="kbd-row-left">
        <span class="kbd-row-label">{props.entry.label}</span>
        <span class="kbd-row-desc">{props.entry.description}</span>
      </div>
      <div class="kbd-row-right">
        <Show when={props.entry.keys !== 'Unassigned'}>
          <button
            type="button"
            class="kbd-row-reset"
            onClick={() => props.onClear(props.entry.id)}
            title={`Clear "${props.entry.label}" keybinding`}
          >
            <X size={10} />
          </button>
        </Show>
        <Show when={props.entry.isModified}>
          <button
            type="button"
            class="kbd-row-reset"
            onClick={() => props.onReset(props.entry.id)}
            title={`Reset "${props.entry.label}" to default: ${props.entry.defaultKeys}`}
          >
            <RotateCcw size={10} />
          </button>
        </Show>
        <Show when={isDefault()}>
          <span class="kbd-row-default-marker">default</span>
        </Show>
        <button
          type="button"
          class={`kbd-binding-btn${props.isRecording ? ' is-recording' : ''}${props.entry.isModified ? ' is-modified' : ''}`}
          onClick={() => props.onToggleRecord(props.entry.id)}
          title={props.isRecording ? 'Press keys to record…' : 'Click to change keybinding'}
          aria-label={`${props.isRecording ? 'Recording' : 'Set'} keybinding for ${props.entry.label}`}
        >
          <Show
            when={!props.isRecording}
            fallback={<span class="kbd-recording-text">Press keys…</span>}
          >
            <Show
              when={props.entry.keys !== 'Unassigned'}
              fallback={<span class="kbd-recording-text">Unassigned</span>}
            >
              <For each={splitKeyCombo(props.entry.keys)}>
                {(key) => <span class="kbd-key-chip">{formatKeyLabel(key)}</span>}
              </For>
            </Show>
          </Show>
        </button>
      </div>
    </div>
  )
}
