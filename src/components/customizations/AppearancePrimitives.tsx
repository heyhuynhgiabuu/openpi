import { Check, RotateCcw } from '@/lib/icons'
import { For, Show } from 'solid-js'

export function AppearanceSavedBadge(props: { visible: boolean }) {
  return (
    <Show when={props.visible}>
      <span class="osp-saved">
        <Check size={10} /> saved
      </span>
    </Show>
  )
}

export function AppearanceResetButton(props: {
  visible: boolean
  label: string
  onClick: () => void
}) {
  return (
    <Show when={props.visible}>
      <button
        class="osp-reset-btn"
        type="button"
        onClick={() => props.onClick()}
        title="Reset to default"
        aria-label={`Reset ${props.label}`}
      >
        <RotateCcw size={11} />
      </button>
    </Show>
  )
}

export function AppearanceFontRow(props: {
  label: string
  description: string
  datalistId: string
  suggestions: readonly string[]
  value: string
  placeholder: string
  previewFont: string
  saved: boolean
  onSave: (value: string) => void
  onReset: () => void
}) {
  return (
    <div class="osp-row">
      <div class="osp-row-left">
        <div class="osp-row-name">
          {props.label}
          <AppearanceSavedBadge visible={props.saved} />
        </div>
        <div class="osp-row-desc">{props.description}</div>
      </div>
      <div class="osp-row-right">
        <AppearanceResetButton
          visible={props.value !== ''}
          label={props.label}
          onClick={props.onReset}
        />
        <div class="osp-font-input-wrap">
          <input
            class="osp-input"
            type="text"
            list={props.datalistId}
            aria-label={props.label}
            value={props.value}
            placeholder={props.placeholder}
            onInput={(e) => props.onSave(e.currentTarget.value)}
          />
          <datalist id={props.datalistId}>
            <For each={props.suggestions}>{(font) => <option value={font} />}</For>
          </datalist>
          <span class="osp-font-preview" style={{ 'font-family': props.previewFont }}>
            Aa
          </span>
        </div>
      </div>
    </div>
  )
}
